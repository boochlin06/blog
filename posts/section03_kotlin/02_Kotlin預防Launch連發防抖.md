# Kotlin 如何預防 Launch 連發：從 UI 物理防禦到 Flow 響應式防抖

> 原文網址：https://boochlin.com/?p=649
> 發布日期：2025-11-14
> 文章編號：649

---

![](https://boochlin.com/wp-content/uploads/2026/09/post_649_featured_opt-300x300.webp)

寫 kotlin coroutine 很常遇到使用者在 1 秒內狂點 10 次按鈕，因為 `launch` 本來就是射後不理(fire-and-forget)，點幾下就會老實開出幾個 coroutine，直接連打 10 次 api 出去。

我自己平常處理這種連發，大概就是看情境挑作法。最直接是在 ui 層把 `button.isEnabled` 在 `launch` 前先關成 `false`(compose 就綁 `enabled`)，進 `finally` 再開回來，不然就是把 `launch` 回傳的 `Job` 留著控制取消或檢查狀態(等於這支任務的遙控器)，如果原本就是一直吐事件的資料流就乾脆丟給 flow operator 處理。

重點還是要先分清楚這是哪種情境，下面拿最常碰到的搜尋跟付款來記一下。

## 搜尋功能：只關心最新的結果

像搜尋框這種情境，使用者短時間內快速輸入 `"A"`、`"AP"`、`"APP"`、`"APPL"`、`"APPLE"`，我們其實只在乎最後那個 `"APPLE"` 的結果。前面那幾次請求不只白花資源，萬一舊請求因為網路抖一下比新請求還晚回來，還會把畫面上正確的結果直接蓋掉。

所以這邊的做法很單純，舊任務還在跑就取消它，馬上跑新的。

先看 `Job` 的寫法，我自己如果在還沒切 flow 的舊 viewmodel 裡會這樣寫

```kotlin
class SearchViewModel(
    private val apiService: SearchApi
) : ViewModel() {
    private var searchJob: Job? = null
    private val _uiState = MutableStateFlow("")
    val uiState: StateFlow<String> = _uiState.asStateFlow()

    fun onSearchQueryChanged(query: String) {
        // 上一個搜尋還在跑就直接取消
        searchJob?.cancel()

        searchJob = viewModelScope.launch {
            try {
                delay(300L)
                val result = apiService.search(query)
                _uiState.value = result
            } catch (e: CancellationException) {
                // 取消例外要往外丟，不能吞掉
                throw e
            } catch (e: Exception) {
                _uiState.value = "Error: ${e.message}"
            }
        }
    }
}
```

這邊我自己踩過兩個小坑，順手記著。第一個是 `catch (e: CancellationException)` 記得要 `throw e` 丟回去(不然外層結構化併發會收不到取消訊號，只印 log 不丟回去偶爾會出怪 bug)；第二個是 coroutine 的取消是協同式的，上面因為有 `delay(300L)` 跟掛起函式所以 `cancel()` 叫下去馬上會停，但如果裡面塞的是純 cpu 迴圈，沒主動加 `ensureActive()` 它是不會理你的。

這點以前常忘。

如果事件已經接成 flow，寫起來就乾淨很多。

通常會把 `debounce` 跟 `mapLatest` 串在一起用(`mapLatest` 其實就是 `transformLatest` 的簡化版)，`debounce(300L)` 負責等使用者停手 300 毫秒才放行，加上 `distinctUntilChanged()` 過濾掉重複字串，最後 `mapLatest` 或 `flatMapLatest` 會在新的 query 進來時自動取消前一個還沒跑完的 `apiService.search`。

寫法如下

```kotlin
@OptIn(FlowPreview::class, ExperimentalCoroutinesApi::class)
class FlowSearchViewModel(
    private val apiService: SearchApi
) : ViewModel() {
    private val queryFlow = MutableStateFlow("")

    val uiState: StateFlow<String> = queryFlow
        .debounce(300L)
        .distinctUntilChanged()
        .mapLatest { query ->
            if (query.isBlank()) {
                ""
            } else {
                try {
                    apiService.search(query)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    "Error: ${e.message}"
                }
            }
        }
        .stateIn(
            scope = viewModelScope,
            started = SharingStarted.WhileSubscribed(5_000L),
            initialValue = ""
        )

    fun onSearchQueryChanged(query: String) {
        queryFlow.value = query
    }
}
```

以前剛寫的時候還傻傻在 `viewModelScope.launch` 裡面又多包一層 `.launchIn(viewModelScope)`(完全多此一舉)，現在直接用 `stateIn` 轉成 `StateFlow` 讓 ui 訂閱，省事很多；另外 `try-catch` 記得要放在 `mapLatest` 裡面(而且要重拋 `CancellationException`)，不能傻傻在外面掛 `.catch { ... }`，不然只要有一次 api 炸錯，上游 `queryFlow` 收集就會直接終止斷流，後面再打字都不會發請求了。

## 付款按鈕：關鍵操作不能打斷

換成「確認付款」或「送出訂單」就完全相反了。

這種一次性的關鍵動作絕對不能被中途取消，在第一次點擊還在跟銀行伺服器溝通、還沒跑完之前，後面不管使用者點幾下都要直接忽略，免得重複下單。

用 `Job` 來擋的話，核心就是進來先看 `paymentJob?.isActive`，正在跑就直接 `return`。不過我自己還會把 ui 狀態鎖一起綁上去，而且搶旗標的動作一定要在呼叫 `launch` 之前做完(用 `compareAndSet(false, true)` 最穩，不然協程還沒排進去前的空窗期還是有可能被手速快的點穿)。

```kotlin
class PaymentViewModel(
    private val apiService: PaymentApi,
    private val orderRepo: OrderRepository
) : ViewModel() {
    private var paymentJob: Job? = null
    private val _isProcessing = MutableStateFlow(false)
    val isProcessing: StateFlow<Boolean> = _isProcessing.asStateFlow()

    fun onPayButtonClicked(idempotencyKey: String) {
        if (paymentJob?.isActive == true) return
        if (!_isProcessing.compareAndSet(expect = false, update = true)) return

        paymentJob = viewModelScope.launch {
            try {
                val result = apiService.processPayment(idempotencyKey)
                // 只有本地不可逆的狀態寫入才包 NonCancellable
                withContext(NonCancellable) {
                    orderRepo.markPaid(result.transactionId)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // 更新錯誤狀態給 UI
            } finally {
                _isProcessing.value = false
            }
        }
    }
}
```

順便記一下 `NonCancellable` 的用法。我以前看範例會把整個網路請求也包進 `withContext(NonCancellable)`，後來想想其實不太對，萬一網路卡 30 秒使用者又關掉畫面，那條連線會一直咬著不放；網路扣款防重複主要靠後端吃 idempotency key，本地寫 db 這種關鍵幾行才需要靠 `NonCancellable` 保護。

如果想統一用 flow 來寫付款觸發，也可以開一個 `MutableStateFlow(false)` 當忙碌信號燈，搭配容量為 1 的 `Channel<String>`(或 `MutableSharedFlow` 檢查回傳值)當點擊入口，重點是在送進去前就先搶旗標，而且送失敗要把旗標復原，免得卡死或連點排在 buffer 裡多扣一次。

大概長這樣

```kotlin
class FlowPaymentViewModel(
    private val apiService: PaymentApi
) : ViewModel() {
    private val _isProcessing = MutableStateFlow(false)
    val isProcessing: StateFlow<Boolean> = _isProcessing.asStateFlow()
    private val paymentTrigger = Channel<String>(capacity = 1)

    init {
        viewModelScope.launch {
            paymentTrigger.receiveAsFlow().collect { idempotencyKey ->
                try {
                    apiService.processPayment(idempotencyKey)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    // 處理付款失敗
                } finally {
                    _isProcessing.value = false
                }
            }
        }
    }

    fun onPayButtonClicked(idempotencyKey: String) {
        // 發進 trigger 前先同步搶旗標，送失敗記得把旗標復原避免鎖死
        if (!_isProcessing.compareAndSet(expect = false, update = true)) return
        if (paymentTrigger.trySend(idempotencyKey).isFailure) {
            _isProcessing.value = false
        }
    }
}
```

寫付款的時候也別手滑把 `collect` 換成 `collectLatest`。

用 `collectLatest` 的話，使用者連點第二下，第一次發出去快要收到回應的扣款協程就會被直接取消掉，伺服器其實已經扣完款，app 這邊卻什麼都沒收到，事後對帳會很想哭。

總之我自己現在分得蠻乾脆的，搜尋這種可中斷的就走 `debounce` 配 `mapLatest`，牽涉到訂單或付款的就用 ui 停用加 `compareAndSet` 跟 `Job` 狀態擋死。
