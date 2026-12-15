# Funny vote APP – 告別 XML 換上 Compose 與重組踩坑雜記（四）

> 原文網址：https://boochlin.com/?p=1288
> 發布日期：2026-09-14
> 文章編號：1288

---

![Funny Vote Compose 重組地獄旗艦封面](../../assets/images/post1288_compose_banner.png)

上次把專案轉成 kotlin 已經是 2018 年的事了，中間一放就是好幾年。

到 2024 年回頭翻這支老專案，android 生態早就跟當年完全不一樣，現在大家寫 UI 幾乎都換成 Jetpack Compose 了，不用再維護一大堆 XML。我原本就懶得寫重複的版面設定（之前那三十幾份 XML 光看目錄就有點阿雜），反正嘴上說說也沒用，就乾脆開了 [kotlin-rewrite 分支](https://github.com/boochlin06/FunnyVote/tree/kotlin-rewrite)，直接把舊畫面全砍掉用純 kotlin 重刻看看，後來延伸出來的狀態重構也在 [mvi-rewrite 分支](https://github.com/boochlin06/FunnyVote/tree/mvi-rewrite)。

這篇主要記一下拆掉 XML 剛換上 Compose 時有多順手，以及裝到實機滑起來卻一路掉幀的排查過程。

---

## 先回顧一下 2016 年的 XML 跟 Adapter

動手拆之前我有先回頭看了一下 2016 年 `mvp` 分支的老寫法。

那時候要做一個投票列表，得先在 `res/layout/item_vote_list.xml` 寫上百行排版，再跑去 Adapter 裡面把元件一個一個撈出來綁資料：

```java
// 2016 年的寫法：BaseAdapter 配 ButterKnife
public class VoteListAdapter extends BaseAdapter {
    private LayoutInflater inflater;
    private List<Vote> voteList;

    @Override
    public View getView(int position, View convertView, ViewGroup parent) {
        ViewHolder holder;
        if (convertView == null) {
            convertView = inflater.inflate(R.layout.item_vote_list, parent, false);
            holder = new ViewHolder(convertView);
            convertView.setTag(holder);
        } else {
            holder = (ViewHolder) convertView.getTag();
        }

        Vote vote = voteList.get(position);
        holder.tvTitle.setText(vote.getTitle());
        holder.tvVoteCount.setText(String.valueOf(vote.getVoteCount()));
        // ID 綁錯型別編譯器也不會擋，跑起來直接 ClassCastException
        return convertView;
    }

    static class ViewHolder {
        @BindView(R.id.tv_title) TextView tvTitle;
        @BindView(R.id.tv_vote_count) TextView tvVoteCount;
        @BindView(R.id.iv_cover) ImageView ivCover;
        @BindView(R.id.btn_vote) Button btnVote;

        public ViewHolder(View view) {
            ButterKnife.bind(this, view);
        }
    }
}
```

現在看自己當年寫的這種東西，真的蠻佩服以前那麼有耐心。

那時候最煩的其實不是打字慢，而是畫面跟邏輯分成兩邊，改個文字顏色要去找 XML，動態隱藏按鈕又回程式寫 `setVisibility`，加上傳統 View 自己會記狀態，只要某個 `if-else` 漏更新一行，按鈕就會卡在上次的狀態變不回來。一個列表光是 Adapter 加 ViewHolder 隨便就兩百行起跳。

---

## 換上 Compose 的前幾天確實很爽

在 `kotlin-rewrite` 分支把舊畫面拆掉換成 Compose 之後，整個世界安靜很多。

沒有 XML、沒有 ButterKnife，也不用再管 `findViewById` 或 Adapter，整個 `MainActivity.kt` 最後縮到只剩 32 行：

```kotlin
// 2024 年的 MainActivity.kt：只剩 32 行的 Compose 容器
@AndroidEntryPoint
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            FunnyVoteTheme {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background
                ) {
                    FunnyVoteApp()
                }
            }
        }
    }
}
```

列表的差距更有感，以前兩百行的 Adapter，換成 `LazyColumn` 幾行就寫完了：

```kotlin
// 當時在 MainScreen.kt 裡的初版寫法（還沒修效能之前）
@Composable
fun VoteList(
    votes: List<VoteData>,
    viewModel: MainViewModel
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        items(votes) { vote ->
            VoteItemCard(
                vote = vote,
                onClick = { viewModel.onVoteClick(vote) }
            )
        }
    }
}
```

不用再煩惱什麼時候要叫 `notifyDataSetChanged()`，資料改了畫面自己會跟著重畫（標準的 `UI = f(State)`）。

本來以為這樣很快就能收工，結果裝到實機上測馬上破功。

---

## 拿 Samsung S23 一滑居然在掉幀

把寫好的 App 裝到 Samsung S23 上，想說旗艦機配 120Hz 螢幕滑起來應該順到飛起吧，結果手指往上一撥——

超卡，肉眼直接看得出頓挫。

幾十筆純文字卡片竟然能在 S23 上滑成這樣，肯定是我哪裡寫爛了。

打開 Android Studio 的 Layout Inspector 勾選 Show Recomposition Counts，手指一滑馬上破案：整排卡片旁邊的重組計數瘋狂往上跳，稍微滑動一點，每張卡片就被重畫了十幾次。

Compose 本來不是應該在參數沒變的時候自動跳過重組（Smart Recomposition）嗎？怎麼資料明明都沒動，還一直從頭重算？

查了兩天 Compose 編譯器的穩定性推斷規則，才抓出兩個藏在寫法裡的坑。

---

### 第一個坑：標準 List 配上全是 var 的資料類別

寫 kotlin 寫習慣了，直覺都會覺得 `List<VoteData>` 是唯讀不可變的。

但編譯到 JVM 底層，kotlin 的 List 其實就是 `java.util.List`，外面隨時可能轉型進去改內容，所以 Compose 編譯器非常保守，直接把標準 `List<T>` 判定成 Unstable。

更慘的是我自己的 `VoteData.kt`，當年為了配合 Room 跟 Gson 方便，裡面的欄位清一色全寫成 `var`：

```kotlin
// 2024 年初版的 VoteData.kt：圖方便全部宣告成 var
@Entity(tableName = "votes")
data class VoteData(
    @PrimaryKey(autoGenerate = true)
    var id: Long = 0,
    var voteCode: String = "",
    var title: String? = null,
    var authorName: String? = null,
    var pollCount: Int = 0,
    var isPolled: Boolean = false
    // 底下還有一堆 var...
)
```

在 Compose 編譯器眼裡，只要類別裡有任何一個 public `var`，整隻 class 就會被打成 Unstable。

外層 List 不穩定，裡面的 `VoteData` 也不穩定，結果就是只要父層稍微有一點狀態變動（例如滑動過程捲軸更新），編譯器就不敢跳過任何卡片，乖乖把整排從頭重算一遍。120Hz 直接掉成幻燈片就是這樣來的。

解法倒是很直接：改用 `kotlinx.collections.immutable` 的 `ImmutableList`，然後把資料類別裡面的 `var` 全換成 `val`，補上 `@Immutable` 跟編譯器保證這包資料建出來就不會再被改：

```kotlin
// 改用 val 並加上 @Immutable，讓編譯器放心跳過重組
@Immutable
data class VoteData(
    val voteCode: String = "",
    val title: String? = null,
    val authorName: String? = null,
    val totalVotes: Int = 0
)
```

---

### 第二個坑：LazyColumn 沒給 key，又在迴圈裡捕獲 unstable 的 viewModel

把 `VoteData` 跟集合改完之後，重組次數確實掉了一大半，但滑動時偶爾還是會跳一下。再細看 `items` 那段，發現還有兩個問題沒清掉。

第一個是 `items(votes)` 沒給 `key = { it.voteCode }`，列表順序一變或有增刪，Compose 認不出誰是原本那張卡，只能整批重排。

第二個是 `onClick = { viewModel.onVoteClick(vote) }`。Compose 編譯器其實會幫只捕獲 Stable 值的 lambda 做自動記憶（auto-memoization），但因為這裡直接抓了 Unstable 的 `viewModel`（還沒修 `@Immutable` 之前連 `vote` 也是 Unstable），編譯器不敢記憶，每次父層重繪就只好重新配一個 lambda，連帶逼著 `VoteItemCard` 跟著重組。

後來把外層改成傳穩定回呼 `(VoteData) -> Unit`，`VoteItemCard` 自己也改成接 `(VoteData) -> Unit`（在卡片內部點擊時再把 `vote` 傳出去），同時把 key 釘死：

```kotlin
// 補上 ImmutableList、唯一 key，並讓 VoteItemCard 直接接穩定回呼 (VoteData) -> Unit
@Composable
fun VoteList(
    votes: ImmutableList<VoteData>,
    onVoteClick: (VoteData) -> Unit
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        items(
            items = votes,
            key = { it.voteCode }
        ) { vote ->
            VoteItemCard(
                vote = vote,
                onClick = onVoteClick
            )
        }
    }
}
```

改完裝回實機看 Layout Inspector，那堆亂跳的數字終於停了，120fps 也穩下來。

---

## 畫面順了，接著換下拉刷新整頁變白

效能修完之後開始接真實資料流。

當時照網路上很常見的 Compose 教學，在 `MainViewModel.kt` 裡開了一個看起來很乾淨的 sealed class：

```kotlin
// 公版教學很常見的寫法
sealed class MainUiState {
    object Loading : MainUiState()
    data class Success(val hotVotes: ImmutableList<VoteData>) : MainUiState()
    data class Error(val message: String) : MainUiState()
}
```

然後在畫面裡用 `when (state)` 切換：

```kotlin
// 問題出在這：下拉刷新一送 Loading，整個列表直接不見
when (val state = uiState) {
    is MainUiState.Loading -> {
        CircularProgressIndicator()
    }
    is MainUiState.Success -> {
        VoteList(votes = state.hotVotes, onVoteClick = onVoteClick)
    }
    is MainUiState.Error -> {
        Text("Error: ${state.message}")
    }
}
```

第一次開 App 載入完全沒問題，但只要在首頁做下拉刷新，畫面馬上變災難。

手指一拉，ViewModel 發出 `MainUiState.Loading`，`when` 立刻切進 Loading 分支，原本好端端在畫面上的投票列表瞬間被清掉，全螢幕變白只剩中間一顆轉圈圈，半秒後資料回來才又整頁彈回去。

每刷新一次就白屏閃一次，這體驗實在太蠢。

教學範例這樣寫圖個方便就算了，實際產品在下拉刷新時舊資料本來就該穩穩留在畫面上，頂多上面轉個小圈圈，哪有一刷新就把整個畫面清空的道理。

---

## 換了皮，底層狀態還是得重整

從以前手敲三十幾份 XML 到現在純 kotlin 寫 `LazyColumn`，開發體驗確實好很多，只是以前不太需要管物件穩定性，換到 Compose 之後就得自己盯著。

但也因為這次下拉白屏，我發現光換 UI 框架其實只解決一半。

底層狀態管理如果不理順，畫面閃起來反而更明顯。下一篇就來記我在 `mvi-rewrite` 分支怎麼換成 MVI 單向資料流，把這個白屏跟多個 Flow 打架的問題一次解掉。
