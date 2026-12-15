# 說到底沒有吐槽以前自己寫的 code 代表你沒進步 – ThreadPoolManager 的原罪

> 原文網址：https://boochlin.com/?p=1022
> 發布日期：2026-08-29
> 文章編號：1022

---

![](https://boochlin.com/wp-content/uploads/2026/09/post_1022_featured_opt.webp)

其實這篇算是回頭檢討一下自己以前常寫的廢 code(雖然現在打開不少舊 project 還是看得到類似的東西)。以前剛寫 android 的時候很愛用自己包的一支 `ThreadPoolManager` 當起手式，原因也沒啥特別的，就是怕大家在 code 裡面到處亂 new thread 把系統資源吃光，想說乾脆集中弄個 pool 當節流閥擋著。順道一提這邊不會從頭教多執行緒，單純把幾個以前沒想清楚的地方隨手記一下。

先看 thread 本身吃的資源。在 linux 底層每 new 一條 java thread，作業系統就得在 kernel space 配置對應的資料結構，還要切大概 1MB 的記憶體給它當 thread stack(如果十幾條沒事幹的 thread 掛在那邊發呆，光站著幾十 MB 就沒了)。

另外還有 context switch 的開銷，當十幾條 thread 同時在背景搶 cpu，處理器就得一直保存跟恢復暫存器，中間不斷踩到 TLB miss 還有 L1/L2 cache 重載，等於算力都耗在排程切換的無效 overhead 上面，結果變成 UI thread 畫畫面跟著卡住掉幀，如果背景剛好又塞了一堆雜事的話。

這很明顯不是我們要的。

## 回頭看當年 google 的 AsyncTask

早期不想自己管 thread 的話，android 官方其實有給一個 `AsyncTask`，不過有維護過舊版 app 的人應該都知道它改版歷史有多尷尬。

最早 android 1.5 是單執行緒排隊跑，到了 1.6 到 2.3 改成平行池(`Core=5, Queue=10, Max=128`)，結果只要同時間丟超過 138 個任務進去，第 139 個就會直接噴 `RejectedExecutionException` 閃退。後來 3.0 之後 google 又默默縮回單執行緒串列，讓整個 app 預設共用同一個 `SERIAL_EXECUTOR`。

全 app 排同一個佇列在實務上真的超難用

假設模組 A 在背景卡了 30 秒處理資料，這時候模組 B 在另一個 page 只是想讀個 2KB 的 local cache，也得乖乖排在後面罰站 30 秒。而且要是直接寫成 Activity 的內部類別也很容易留住參考搞出 memory leak，更常看到的是 Fragment 都已經 Detach 了，背景任務跑完切回主執行緒呼叫 `requireActivity()`，直接噴 `IllegalStateException: Fragment not attached` 當場閃退。

至於那個 `cancel(true)` 老實說也蠻雞肋的。

呼叫下去底層 thread 根本不會自己停，如果你沒在迴圈裡面檢查狀態，那個迴圈還是會在背景繼續跑耗電，只是跑完不進 callback 而已。

## 平常在 Crashlytics 真正容易炸的三種狀況

後端面試很愛考死鎖，但在 android app 上我自己反而很少遇到，畢竟主執行緒只要卡死 5 秒系統就直接跳 ANR 了。平常在 Crashlytics 上面比較常修到的反而是下面這幾種。

第一個是搜尋框或連點 button 的時序錯亂(也就是舊資料蓋掉新資料)，例如使用者在搜尋框先打『A』送出請求，剛好網路慢跑了 2 秒，接著馬上再打『AB』送第二次請求，這次 0.2 秒就回來了，畫面上會先出來正確的『AB』，結果過一秒多前面那個『A』才慢吞吞回來，直接把新畫面蓋成舊結果。

這種情況加鎖完全沒用。

連按兩次按鈕或切 tab 也是一樣，鎖只管併發不能同時跑，根本不管誰先回來。

第二個是離開畫面後的 UI callback，背景 thread 做完事情開開心心用 `mainHandler.post()` 回主執行緒想更新畫面，但使用者早就按返回鍵退出了，Fragment 已經 Detach 或 view 早就銷毀，硬塞進去一樣噴 `IllegalStateException`。

第三個則是池子沒設上限，圖方便直接開無上限的 pool，遇到請求瞬間暴增讓 thread 一路開到爆，就會直接撞到 `pthread_create failed`。

這幾個坑以前真的修到很煩。

## 現在改用 Kotlin Coroutines 的做法

現在寫 android 基本上不太需要自己刻 `ThreadPoolManager` 了，直接轉去用 Kotlin Coroutines 會乾淨很多。

吃 cpu 算力的工作就丟給 `Dispatchers.Default`(會綁定實體核心數，最少保底 2 條)，網路跟 db 這種等待型的操作切去 `Dispatchers.IO`，把任務掛在 `viewModelScope` 底下讓使用者離開頁面走進 `onCleared()` 時自動全部 cancel 掉，畫面那邊再用 `viewLifecycleOwner` 搭 `repeatOnLifecycle`(寫 Compose 就用 `collectAsStateWithLifecycle`)去收 `StateFlow`，就不用在背景握著 view。

而且 `suspend` 的好處是讓請求掛起而不卡死整條 thread，一條 thread 就能扛住很多併發，不太會再看到 `pthread_create failed`。

以下簡單記一下搜尋防連點的寫法

```kotlin
@OptIn(FlowPreview::class)
class SearchViewModel(
    private val repository: SearchRepository
) : ViewModel() {

    private val queryFlow = MutableStateFlow("")
    private val _uiState = MutableStateFlow(SearchUiState())
    val uiState: StateFlow<SearchUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            queryFlow
                .debounce(300L)
                .distinctUntilChanged()
                .collectLatest { query ->
                    if (query.isBlank()) return@collectLatest
                    try {
                        val items = repository.search(query)
                        _uiState.update { it.copy(items = items, error = null) }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        _uiState.update { it.copy(error = e.message) }
                    }
                }
        }
    }

    fun onQueryChanged(query: String) {
        queryFlow.value = query
    }
}
```

用 `debounce(300L)` 搭 `collectLatest` 之後，只要新請求一進來底層就會自動 cancel 前一次還沒跑完的舊請求。

連自己寫 `isCancelled` 旗標都省了。

唯一要小心的是 `catch (e: CancellationException)` 那行一定要重丟出去，不然外層寫 `catch (e: Exception)` 把它吃掉的話，取消機制就失效了。
