# Funny Vote 改版雜記（五）：狀態互打受不了，乾脆改寫成 MVI 順便修白屏

> 原文網址：https://boochlin.com/?p=1297
> 發布日期：2026-09-14
> 文章編號：1297

---

![Funny Vote MVI 單向流旗艦封面](../../assets/images/post1297_mvi_banner.png)

上一篇在 `kotlin-rewrite` 剛把 Compose 卡頓修完，資料流一接上就碰到一個很蠢的現象：在首頁手指往下拉刷新，ViewModel 一送出 `MainUiState.Loading`，畫面上原本好好的投票列表瞬間被清光，整頁變白剩中間一顆轉圈圈，等半秒資料抓回來才又整個彈回來。

自己測兩次都想把 App 刪了。

原本想說不然回頭用習慣的 MVVM 東修西補算了，但想了一下又怕越補越亂，乾脆直接另外切一條 [mvi-rewrite 分支](https://github.com/boochlin06/FunnyVote/tree/mvi-rewrite)，把整套狀態流改成 MVI 單向資料流（UDF）。

這篇就記一下改完之後順手解掉的幾個狀態怪病。

---

## 為什麼最後沒走傳統 MVVM

以前寫 MVVM，我其實很習慣在 ViewModel 裡開一堆各自獨立的 Flow：

```kotlin
// 以前習慣的 MVVM 寫法：每個狀態各自為政
class LegacyHomeViewModel : ViewModel() {
    val isLoading = MutableStateFlow(false)
    val voteList = MutableStateFlow<List<VoteData>>(emptyList())
    val errorMessage = MutableStateFlow<String?>(null)
    val toastMessage = MutableSharedFlow<String>()
}
```

畫面單純的時候這樣寫完全沒問題，但只要同時有遠端 API 跟本地 Room 快取在跑，就很容易開始打架。

比方說剛進頁面 `isLoading` 設成 `true`，網路剛好抖一下逾時，協程把 `errorMessage` 填成 `"網路連線逾時"`，偏偏這時候 Room 的快取 Flow 剛好讀完塞進十筆舊資料，使用者又順手點到某張卡片觸發 `toastMessage`。因為四個流是分開送的，畫面就直接長成一個很荒謬的組合：轉圈圈還在轉、中間卡一行紅字錯誤、背後排著十筆舊列表、底下還在跳 Toast。

這就是常講的狀態撕裂（State Tearing）。

沒有統一的資料來源，哪邊漏掉 reset 一個欄位，畫面就會卡在奇怪的中間態。

---

## 把所有狀態收進同一個 HomeUiState

解掉下拉白屏跟狀態打架的方法其實蠻單純的，就是讓整個畫面只認一個不可變的 `data class`。配合上一篇踩過的 Compose 穩定性坑，這裡我也順手加上 `@Immutable` 跟 `ImmutableList`：

```kotlin
// 首頁唯一狀態來源：把初次載入跟下拉刷新拆開
@Immutable
data class HomeUiState(
    val isLoading: Boolean = false,
    val isRefreshing: Boolean = false,
    val hotVotes: ImmutableList<VoteData> = persistentListOf(),
    val errorMessage: String? = null
) : UiState
```

解決白屏的關鍵其實就只是把 `isLoading` 跟 `isRefreshing` 分開。

剛進頁面還沒任何資料時，`isLoading = true` 且 `hotVotes` 是空的，中間轉個圈很正常；但如果是使用者下拉刷新，我就只動 `isRefreshing = true`，原本的 `hotVotes` 原封不動留著。

回到 Compose 畫面這端，不用再寫那種會把整個列表拔掉的 `when (state)`，直接用 Material 3 的 `PullToRefreshBox` 把列表跟轉圈圈包起來疊圖層就好（記得補 `@OptIn(ExperimentalMaterial3Api::class)`，不然編譯會過不了）：

```kotlin
// 用 PullToRefreshBox 當外層容器包住列表，下拉刷新時舊資料留在原地
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    state: HomeUiState,
    onIntent: (HomeUiIntent) -> Unit,
    onVoteClick: (VoteData) -> Unit
) {
    PullToRefreshBox(
        isRefreshing = state.isRefreshing,
        onRefresh = { onIntent(HomeUiIntent.Refresh) },
        modifier = Modifier.fillMaxSize()
    ) {
        if (state.hotVotes.isNotEmpty()) {
            VoteList(votes = state.hotVotes, onVoteClick = onVoteClick)
        }

        if (state.isLoading && state.hotVotes.isEmpty()) {
            CircularProgressIndicator(modifier = Modifier.align(Alignment.Center))
        }
    }
}
```

改完實測一下，下拉時只有頂部指示圈滑出來轉，底下列表穩穩待在原地，資料回來再平滑替換上去，完全不閃白屏。

早知道就這樣寫，當初照教學硬切 `sealed class` 根本自找麻煩。

---

## 把 Toast 跟頁面跳轉趕出 UiState

狀態收斂完，下一個很容易踩的坑是一次性事件（Side-effect），像跳 Snackbar、跳 Toast 或點卡片跳去投票詳情頁。

如果偷懶把 `val toastMessage: String? = null` 直接塞進 `UiState`，很快就會遇到經典慘案：投完票跳完一次 `"投票成功"`，使用者把手機轉橫讓 Activity 重建，Compose 重新訂閱 `UiState` 的時候，那個 `"投票成功"` 又會自己再跳出來一次。

所以持久的畫面外觀我留給 `UiState` 走 `StateFlow`，一次性事件另外拆成 `UiEffect`，在 ViewModel 裡面用 `Channel<HomeUiEffect>(Channel.BUFFERED)` 配 `receiveAsFlow()` 吐出去，保證只消費一次：

```kotlin
// 獨立出來的一次性副作用
sealed interface HomeUiEffect : UiEffect {
    data class ShowToast(val message: String) : HomeUiEffect
    data class NavigateToDetail(val voteId: String) : HomeUiEffect
}

// 用有緩衝的 Channel 轉 Flow，旋轉螢幕不會重放也不容易漏掉
private val _effect = Channel<HomeUiEffect>(Channel.BUFFERED)
val effect = _effect.receiveAsFlow()
```

Composable 這邊用 `LaunchedEffect(Unit)` 收。有個小細節要注意，`showSnackbar` 是 `suspend` 函式，如果直接寫在 `collect` 裡面會卡住整個迴圈直到 Snackbar 消失（這期間要是送出跳頁事件就會被卡住），所以多包一層 `launch` 才不會互擋：

```kotlin
LaunchedEffect(Unit) {
    viewModel.effect.collect { effect ->
        when (effect) {
            is HomeUiEffect.ShowToast -> launch {
                snackbarHostState.showSnackbar(effect.message)
            }
            is HomeUiEffect.NavigateToDetail -> onNavigateToDetail(effect.voteId)
        }
    }
}
```

拆開之後手機怎麼轉都不會亂跳重複的 Toast，省心很多。

---

## 統一入口：所有操作都走 Intent

以前我寫 ViewModel 還有個壞習慣，功能越加越多，public 方法就散得滿檔案都是：`loadData()`、`refresh()`、`onClickItem()`、`filterCategory()`，過兩個月自己都忘了哪個方法到底是哪顆按鈕叫的。

改成 MVI 之後我把這些零散的 public 方法全關掉，只留一個 `processIntent` 當入口，所有 UI 動作寫成 `HomeUiIntent`：

```kotlin
// 把所有使用者操作收成強型別 Intent
sealed interface HomeUiIntent : UiIntent {
    object Refresh : HomeUiIntent
    data class VoteOption(val voteId: String, val optionId: String) : HomeUiIntent
    data class FilterCategory(val category: String) : HomeUiIntent
}
```

ViewModel 裡面就統一分派：

```kotlin
fun processIntent(intent: HomeUiIntent) {
    when (intent) {
        is HomeUiIntent.Refresh -> handleRefresh()
        is HomeUiIntent.VoteOption -> handleVote(intent.voteId, intent.optionId)
        is HomeUiIntent.FilterCategory -> handleFilter(intent.category)
    }
}
```

這種寫法平常沒什麼感覺，但查 bug 的時候真的省力很多。只要在 `processIntent` 門口印一行 log，使用者剛剛按過什麼順序一目了然。寫 unit test 也單純，丟一個 `HomeUiIntent.Refresh` 進去，驗最後吐出來的 `HomeUiState` 對不對就行。

---

## 改完的想法

老實說，走 MVI 樣板 code 確實多了一點，每個畫面都要寫 `State`、`Intent`、`Effect` 三件套。

但寫久了覺得這點工蠻值得的，沒有狀態打架、不會下拉白屏、轉螢幕也不會重跳 Toast，比事後花時間追哪個 Flow 忘記清空划算多了。

只是底層架構剛穩下來，看一看手上的 App 又發現一個問題：現在畫面其實缺了一大堆十年前原版的功能，像 6 頁新手導覽、分享彈窗、四層關於頁面跟個人中心都還沒搬過來。強迫症發作就決定先別急著收工，下一篇直接來補畫面。
