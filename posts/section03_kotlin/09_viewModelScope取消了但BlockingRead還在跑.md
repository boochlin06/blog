# viewModelScope 取消了，為什麼你的 Blocking Read 還在跑

> 原文網址：https://boochlin.com/?p=1659
> 發布日期：2026-12-15
> 文章編號：1659

---

![Android viewModelScope 取消與 Blocking IO 洩漏封面圖：scope 停止後底層阻塞讀取仍持續直到 invokeOnCancellation 關閉連線](https://boochlin.com/wp-content/uploads/2026/12/coroutine-blocking-read-cover.webp)

在 android 裡用 `viewModelScope` 開下載，按 Back 退回上一頁、`ViewModel` 的 `onCleared()` 都跑完了、log 也印出 `screen closed`，結果下載還是照樣在背景跑完，這種事寫案子的時候其實很容易漏掉。

我自己以前(寫 [Thread 和 Coroutine 的理解](https://boochlin.com/?p=667) 那時候)也覺得 `scope.cancel()` 應該會直接把底下的 thread 停掉，但照 [Kotlin 官方取消文件](https://kotlinlang.org/docs/coroutines-cancellation.html) 說的，coroutine 取消本來就是協作式，只會把 `Job` 標成 `Cancelling`，等裡面的 suspend function 自己檢查狀態再丟 `CancellationException`，不配合的話按返回其實啥都不會發生。

平常最容易踩到的漏跑寫法大概就下面這三種。

## 三種關掉畫面還會繼續漏跑的寫法

![三種 Android Coroutine 在畫面關閉後仍持續洩漏的寫法與修正對照圖：GlobalScope、NonCancellable 與 Blocking Read](https://boochlin.com/wp-content/uploads/2026/12/coroutine-three-leaks-diagram.webp)

### 1. 用 GlobalScope 啟動任務

這個老掉牙了，但舊專案偶爾還是翻得到。`GlobalScope` 沒有綁父層 `Job`（官方也直接標成 `@DelicateCoroutinesApi`），你按返回把 `ViewModel` 清掉，對它來講完全沒事發生，20 塊資料照樣一路載完。

解法沒啥好說的，跟著畫面走的任務就乖乖放進 `viewModelScope.launch`。如果這件工作真的需要活得比畫面久（比方說送出訂單或背景同步），照 [Android Coroutines 最佳實踐](https://developer.android.com/kotlin/coroutines/coroutines-best-practices) 應該自己注入一個生命週期明確的 application-level `CoroutineScope`，不要貪方便寫 `GlobalScope`。

### 2. 把 withContext(NonCancellable) 包在主要工作外面

這個比 `GlobalScope` 還容易踩。有時候只是怕下載到一半被取消會漏掉存進度，順手就把整段下載加存檔包進 `withContext(NonCancellable)`：

```kotlin
// 錯誤：整個 download 都被包進 NonCancellable，取消訊號完全進不去
viewModelScope.launch {
    withContext(NonCancellable) {
        downloader.download(tag)
        downloader.saveProgress(tag)
    }
}
```

[NonCancellable](https://kotlinlang.org/api/kotlinx.coroutines/kotlinx-coroutines-core/kotlinx.coroutines/-non-cancellable/) 本身是一個永遠維持 Active 的 `Job`，這樣包等於親手切斷了父子結構化併發。它原本只該用在 `finally` 裡面做非常短的收尾動作：

```kotlin
// 正確：主要工作吃正常取消，只有 finally 裡的短收尾用 NonCancellable
viewModelScope.launch {
    try {
        downloader.download(tag)
    } finally {
        withContext(NonCancellable) {
            downloader.saveProgress(tag)
        }
    }
}
```

這樣按返回時 `download()` 就會真的停掉，只剩最後的 `saveProgress()` 跑完。

### 3. 寫進 viewModelScope 了，但裡面卡著 Blocking Read

比方說在本機 `127.0.0.1` 測一台慢速 server，每 500 ms 吐 1 KB、總共送 20 個 chunk（大約跑 10 秒），就算乖乖寫成 `viewModelScope.launch(Dispatchers.IO)`，只要裡面跑的是傳統阻塞式 I/O 迴圈（`HttpURLConnection` 配 `DataInputStream.readFully`），既沒有掛起點也沒檢查 `isActive`：

```kotlin
// 錯誤：雖然在 viewModelScope 內，但阻塞迴圈從不檢查取消狀態
fun fetchBlocking(api: ReportApi, chunkCount: Int, chunkSize: Int) {
    val connection = api.open()
    val input = DataInputStream(connection.inputStream)
    val buffer = ByteArray(chunkSize)
    var received = 0
    try {
        while (received < chunkCount) {
            input.readFully(buffer)
            received++
        }
    } finally {
        connection.disconnect()
    }
}
```

這樣根本沒停。

coroutine 明明已經被標記取消了，IO thread 還是默默把 20 塊全讀完才進 `finally`。

最基本的補救是在每輪讀取前加一行 `ensureActive()`：

```kotlin
import java.io.DataInputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

suspend fun fetchCooperative(api: ReportApi, chunkCount: Int, chunkSize: Int) =
    withContext(Dispatchers.IO) {
        val connection = api.open()
        val input = DataInputStream(connection.inputStream)
        val buffer = ByteArray(chunkSize)
        var received = 0
        try {
            while (received < chunkCount) {
                ensureActive()
                input.readFully(buffer)
                received++
            }
        } finally {
            connection.disconnect()
        }
    }
```

## 還沒完：ensureActive 叫不醒已經卡死的 Socket

這裡還有個很現實的邊界。

`ensureActive()` 只能在「下一個 chunk 開始前」攔截。如果你的執行緒當下已經卡在 `input.readFully(buffer)` 裡面等遠端回應，對方網路又突然死掉拖到 5 秒甚至 30 秒 readTimeout，那 `ensureActive()` 根本沒機會執行，這條 IO thread 還是得傻傻卡到 timeout 為止。

有人會問那改包 [`runInterruptible`](https://kotlinlang.org/api/kotlinx.coroutines/kotlinx-coroutines-core/kotlinx.coroutines/run-interruptible.html) 行不行？

這要看底層呼叫吃不吃 `Thread.interrupt()`。

`runInterruptible` 做的事是在 coroutine 取消時幫你呼叫執行緒的 `interrupt()`。遇到 `Thread.sleep`、`BlockingQueue.take` 或 NIO 的 `InterruptibleChannel` 確實有效，但如果是傳統 `HttpURLConnection` 或一般 `java.io.InputStream.read()`，socket 阻塞讀取並不會因為 thread interrupt 就醒來。

真要在取消當下立刻斷開進行中的網路請求，得把 `suspendCancellableCoroutine` 的 `invokeOnCancellation` 接到實體連線或 client 的 `cancel()` 上。像 Retrofit 從 2.6.0 引入的 [`Call.await()`](https://raw.githubusercontent.com/square/retrofit/trunk/retrofit/src/main/java/retrofit2/KotlinExtensions.kt) 骨子裡就是這樣寫的，直接透過 `continuation.invokeOnCancellation { cancel() }` 去觸發 OkHttp [`Call.cancel()`](https://raw.githubusercontent.com/square/okhttp/master/okhttp/src/commonJvmAndroid/kotlin/okhttp3/Call.kt) 把底層連線切掉：

```kotlin
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import retrofit2.Call
import retrofit2.Callback
import retrofit2.HttpException
import retrofit2.Response

// Retrofit KotlinExtensions.kt 的核心取消橋接概念
suspend fun <T : Any> Call<T>.awaitCancellable(): T =
    suspendCancellableCoroutine { continuation ->
        continuation.invokeOnCancellation { cancel() }
        enqueue(object : Callback<T> {
            override fun onResponse(call: Call<T>, response: Response<T>) {
                if (response.isSuccessful) {
                    val body = response.body()
                    if (body == null) {
                        continuation.resumeWithException(NullPointerException("Response body is null"))
                    } else {
                        continuation.resume(body)
                    }
                } else {
                    continuation.resumeWithException(HttpException(response))
                }
            }

            override fun onFailure(call: Call<T>, t: Throwable) {
                continuation.resumeWithException(t)
            }
        })
    }
```

其實這跟上一篇記的 [Porter 用 ProfilingManager 抓到 GMS 定位洩漏 25 個 MainActivity](https://boochlin.com/?p=1653) 是完全同一件事：只要 coroutine 外層取消了、底層 callback 或 I/O 沒跟著收到取消指令，工作就會一路活在背景吃資源。

## 平常要巡專案可以直接搜哪幾個字

如果手上有舊專案想順手檢查一下，我自己會直接用 IDE 全專案搜這三個東西：`GlobalScope`、`NonCancellable`（看有沒有包錯地方，把業務邏輯包進去而不是只在 `finally`），還有 `Dispatchers.IO` 底下自己手寫的阻塞 `while` 讀取迴圈。

能用 OkHttp／Retrofit 原生 `suspend` 就別手刻 `HttpURLConnection` 阻塞迴圈。

省事很多。

參考資料：

- https://www.youtube.com/watch?v=y1PthvU3Inw
- https://github.com/ShipItAndroid/shipit-coroutine-cancellation-leak
