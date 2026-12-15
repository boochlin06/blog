# Porter 用 ProfilingManager 砍掉 56% 可感知 ANR 跟 35% 記憶體的實戰筆記

> 原文網址：https://boochlin.com/?p=1653
> 發布日期：2026-12-14
> 文章編號：1653

---

![Android ProfilingManager 實戰筆記封面圖：線上採樣讓可感知 ANR 下降 56%、P99 記憶體下降 35%](https://boochlin.com/wp-content/uploads/2026/12/porter-profiling-manager-cover.webp)

前陣子在 Android Developers Blog 翻到一篇印度物流平台 Porter 導入 `ProfilingManager` 的案例，老實說裡面幾招還蠻實用的。像我們平常寫 Android 碰過低階機跑長流程的人應該都懂，記憶體慢慢往上墊、GC 越跑越勤最後炸 ANR 跟 OOM 的問題，拿本機旗艦機接 Android Studio Profiler 根本很難重現，看傳統 log 或 crash report 往往也抓不到頭緒(Porter 自己就承認以前光是追一個第三方 lib 的 leak 就手動試了好幾個禮拜)。

先講背景。截至 2026 年 11 月，Porter 每個月在印度五十多個城市有超過一百萬名司機在跑單，司機端 app 100% 跑在 Android 上，乘客端也有 75%，而且大部分司機拿的是低階機，一上線就是連續掛好幾個小時。

他們對比六月底跟九月初的 Android vitals 數據，幾個指標降幅都蠻有感的：P99 記憶體(Anon RSS + Swap)掉了 35.5%(少了大概 220 MB)，使用者可感知 ANR 少 56.0%，整體 ANR 降 28.4%，每週致命 OOM 崩潰少 71.5%，嚴重凍結影格降 37.3%，慢冷啟動也降了 36.0%。

這種幅度靠本機肉眼看 code 基本上很難調出來。

## 線上收 profile 最怕惹毛用戶，防護網怎麼鋪

如果我自己要在專案裡推線上收集 heap dump 跟 system trace，主管第一個問的一定是會不會耗電、拖慢畫面，還有吃掉用戶行動網路流量。

`ProfilingManager` 本身在系統層已經做了 rate limiting 跟資源控管，不過 Porter 沒有只靠系統預設，自己在前面多墊了好幾層防線：

新設定上線前會先開 shadow mode 跑一輪，只統計檔案大小跟觸發頻率，確定資料量不會失控才真的開啟上傳。抓下來的檔案先在手機端跑 gzip 壓過(payload 體積直接縮到原本的 3.5 到 4 分之一)，再交給 `WorkManager` 綁定一定要連上不計費 Wi-Fi 才傳，必要時也能加上充電跟待機條件。

遠端 server config 還放了總開關、最低電量跟剩餘空間門檻、每日分群上限、冷卻時間，以及靠單裝置穩定雜湊分桶(stable per-device bucket hashes)控制每個 flow 的採樣比例。剛開始上線時也先只抓背景流程，確定沒拖慢效能(沒 regression)才放開到前景。

上傳到 GCS 的路徑長這樣：

```text
v1/<app_version>/<artifact_type>/[<flow_id>/]<uuid>.pftrace.gz
```

自訂 metadata 只留 RAM 大小、電量、OS 版本跟 flow ID 這些裝置環境資訊，完全不塞 PII。上傳成功手機本地檔馬上刪，傳失敗的最多也在 app 私有目錄留三天就清掉。

把裝置規格塞進 object metadata 這招我自己覺得最聰明。後面要查某個低階機型或 OS 分布直接篩 metadata 就好，不用傻傻把幾 MB 的檔案全載下來解。

![Porter 線上 ProfilingManager 四階段管線架構圖：Triggers、Safeguards、Cloud Storage 與 Bulk Analysis](https://boochlin.com/wp-content/uploads/2026/12/porter-profiling-pipeline-diagram.webp)

## 只靠系統觸發雜訊太高，得搭自己寫的監控

`ProfilingManager` 需要 Android 15 (API 35) 以上，系統自動觸發的 `TRIGGER_TYPE_*` 則要到 Android 16 (API 36) 以上才支援。Porter 這邊註冊了 `TRIGGER_TYPE_APP_FULLY_DRAWN` 抓慢冷啟動(直接抓到 `WorkManager.initialize()` 在 `Application.onCreate()` 同步卡主執行緒)，也開了 `TRIGGER_TYPE_ANR`。不過低階機很多 ANR 是整台裝置 CPU 吃緊拖出來的，只看系統觸發雜訊太高，最後幫上最大忙的反而是自己補的 app-driven 採樣。

記憶體這塊他們寫了個 JVM 監控，每 10 到 15 秒去查一次 `Runtime.getRuntime().totalMemory()`、`freeMemory()` 跟 `maxMemory()`，只要 Java heap 連續超出門檻就主動觸發一次 heap dump。

看到這裡你可能會納悶，Java heap 上限通常也就 256 MB 左右(除非有另外調大設定)，監控它怎麼能把 P99 總記憶體壓掉 220 MB？其實之前在 [GC 是唯一會關心你 OOM 的好人](https://boochlin.com/?p=453) 那篇也提過類似概念，Java 層漏掉的 `Activity`、`MapView` 跟 `WebView` 實例本身是 GC root，背後往往死死拉著一大堆 Google Maps 的 OpenGL texture、`HardwareRenderer` surface 跟 Chromium native memory，把外層 Java 殼子清掉，連帶幾百 MB 的 native 記憶體就跟著吐回來了。

高負載 UI 流程的 system trace 則是用 AndroidX Tracing 埋自訂 slice marker，搭配 AndroidX Core Profiling 的 `Profiling.requestProfiling`、`SystemTraceRequestBuilder` 跟 `CancellationSignal`，進畫面開錄、離開或逾時就直接靠 `CancellationSignal` 停掉。每筆檔案的 artifact ID 還會寫進 Crashlytics custom key 跟 Jetpack DataStore，等下次重開時拿去跟 `ApplicationExitInfo` 串起來，丟進 BigQuery 就能把退出原因跟當時的現場快照對在一起看。

## 後端怎麼消化每天灌進來的檔案

線上 profile 抓一堆回來沒排程消化，其實跟沒抓一樣。

Heap dump 這邊他們排了每日 job，用 `trace_processor` bundle 配該版本的 R8 mapping 檔自動反混淆，再跑 Perfetto SQL 撈出 LeakCanary 風格的引用鏈、retained MB、shallow MB 跟實例數，每天整理成摘要推到 Slack。工程師先讓 Perfetto AI skill 看過一輪，最後再進 Perfetto UI 的 Heap Dump Explorer 人工確認。

System trace 則是拿 Batch Trace Processor 配 Python 跟 Pandas 一次跑幾百份，把掉幀比例跟裝置等級畫成圖，哪個流程在低階機特別慘一眼就能看到。

## 實際挖出來的三個經典坑

架完上面那整套，最後抓到的三個問題其實都很真實，平常專案裡還真容易中招。

### 1. 沒接好取消機制的定位請求，一次卡住 25 個 MainActivity

他們看 heap dump 發現記憶體裡同時活著 25 個已經關掉的 `MainActivity`，dominator tree 一大片全被 `CancellableContinuationImpl` 吃掉。

追下去發現有段單次定位的 code 包在 `suspendCancellableCoroutine` 裡，傳給 GMS `FusedLocationProviderClient` 的竟然是一個永遠回傳 `false`、什麼都不做的假 `CancellationToken`，也沒把 coroutine 取消轉給底層的 GMS Task。只要 coroutine 逾時或取消，底層 Task 繼續活著抓著 listener，連帶把 DI 容器跟 helper 裡面的 `MainActivity` 強參照全釘死。

改成用正規的 `CancellationTokenSource` 並接上 `invokeOnCancellation` 跟三態回呼(實務上呼叫 `getCurrentLocation` 前仍需先確認定位權限)：

```kotlin
import android.location.Location
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationToken
import com.google.android.gms.tasks.CancellationTokenSource
import com.google.android.gms.tasks.OnTokenCanceledListener
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

// 修正前（原文僅示範假 token，此處補齊泛型與 listener 方便對照）：
// 假 token 不處理取消，coroutine 結束後 GMS Task 仍抓著 listener
suspend fun fetchLocationLeaky(
    fusedLocationProviderClient: FusedLocationProviderClient
): Location? = suspendCancellableCoroutine { continuation ->
    val cancellationToken = object : CancellationToken() {
        override fun onCanceledRequested(l: OnTokenCanceledListener) = this
        override fun isCancellationRequested() = false
    }
    fusedLocationProviderClient
        .getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, cancellationToken)
        .addOnSuccessListener { location ->
            if (continuation.isActive) continuation.resume(location)
        }
}

// 修正後：用 CancellationTokenSource 連動取消，並補齊 success / failure / canceled 三態
suspend fun fetchLocationSafe(
    fusedLocationProviderClient: FusedLocationProviderClient
): Location? = suspendCancellableCoroutine { continuation ->
    val tokenSource = CancellationTokenSource()
    continuation.invokeOnCancellation { tokenSource.cancel() }
    fusedLocationProviderClient
        .getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, tokenSource.token)
        .addOnSuccessListener { location ->
            if (continuation.isActive) continuation.resume(location)
        }
        .addOnFailureListener { error ->
            if (continuation.isActive) continuation.resumeWithException(error)
        }
        .addOnCanceledListener {
            if (continuation.isActive) continuation.cancel()
        }
}
```

這種 leak 在開發機測五分鐘根本不會現形。

司機掛在線上跑十小時就直接爆了。

### 2. 第三方 SDK 的 WorkManager 無窮重排

第二個坑是某個第三方 SDK 的 worker 偶爾在啟動時初始化失敗，fallback 邏輯竟然用 `ExistingWorkPolicy.REPLACE` 加 0 秒延遲把自己無限重排回去。

連續跑 10 到 12 小時，某些情境下能滾出數百萬個 WorkManager 內部物件直到致命 OOM；他們批量掃完 heap dump 也看到，光是其中兩個 worker 就佔了超過 625,000 個物件，硬吃掉將近 65% 的 Java heap。修法就是補好初始化檢查，失敗時明確 cancel 掉不要讓它原地死循環。

### 3. WebView 裡一張 4.5 MB 的循環 GIF

最後這個我覺得最好笑。用 Batch Trace Processor 批量掃完，發現某個高流量活動頁中位數掉幀率竟然衝到八成左右，主執行緒 `Choreographer#doFrame` 一卡就是 850 ms(以前寫 [Systrace 分析 UI 效能](https://boochlin.com/?p=51) 時也碰過類似那種主執行緒被莫名卡住的狀況)。

往下追 Binder transaction，看到 UI thread 卡在同步跨行程呼叫 `webview_service`，底層 WebView GPU thread 整個堵死。結果元兇只是一張塞在 WebView 裡、沒最佳化又一直重複播的 4.5 MB GIF，直接把低階機 CPU 渲染吃滿。後來把那張循環 GIF 換成最佳化過的網頁圖檔(web graphics)，整個流程才順下來。

## 看完我自己留下的幾個重點

整篇讀完我覺得最重要的觀念其實只有一句：別把 `ProfilingManager` 當成萬靈丹全 app 亂開。

系統本來就有採樣頻率跟硬體限制，得先從 Android vitals 跟 crash 趨勢定出假設，鎖定高風險流程或 Java heap 門檻再抓，雜訊才會低。再來就是遠端開關、gzip、Wi-Fi 上傳條件跟 object metadata 第一天就要先鋪好，不然上線出事真的會被罵翻。

如果團隊規模不大，懶得自己從頭刻 GCS 加 Perfetto SQL 這套分析管線，文末也有提到現在 Datadog、Firebase Crashlytics、Measure.sh 跟 Sentry 都已經支援 `ProfilingManager` 了(個人做中小型 app 大概也會直接接現成 SDK，沒必要自己養一套)。

原文細節跟 Perfetto 截圖看這篇：

https://developer.android.com/blog/posts/porter-cut-anrs-memory-use-profiling-manager
