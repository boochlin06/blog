# Kotzilla 接 MCP 讓 AI Agent 修 Android 崩潰、ANR 跟冷啟動實戰筆記

> 原文網址：https://boochlin.com/?p=1680
> 發布日期：2026-12-15
> 文章編號：1680

---

在 terminal 開 AI agent 追 android 的 crash 跟 ANR，看不到 runtime trace 其實很難修。

靜態 code 翻來翻去都一樣。之前在 [Android Dev Summit 回歸重點整理](https://boochlin.com/?p=1667) 提過 Studio 透過 ACP 接外部 agent，不過遇到冷啟動變慢或執行緒卡住的時候，還是得自己開控制台撈 logcat 一段一段複製貼過去。

老實說貼個兩次沒對到重點就蠻煩的。

我最近拿 Kotzilla SDK 配它家的 Hosted MCP server 接進 Claude Code 跟 Codex 跑了一輪，裝好直接讓 agent 去拉線上的 session trace 跟問題清單，對中小型專案或本來就用 Koin 的 app 來說省事很多。

跟上次寫 [Porter 用 ProfilingManager 砍半 ANR 與記憶體](https://boochlin.com/?p=1653) 那種得自己架 GCS 加 Perfetto SQL 的重型管線比起來，這套不用搞那麼重。

下面簡單記一下整套串法跟實際看下來的幾個重點。

## 把 MCP Server 接進 Agent，順便讓它自己裝 SDK

Kotzilla 提供的 Hosted MCP endpoint 在 `https://mcp.kotzilla.io/mcp`，走 Streamable HTTP 傳輸，認證是導去瀏覽器做 `console.kotzilla.io` 的 OAuth 登入。平常是用 Claude Code 或 Codex 的話，加進去的指令就各一行：

```bash
claude mcp add --transport http kotzilla https://mcp.kotzilla.io/mcp
codex mcp add kotzilla --url https://mcp.kotzilla.io/mcp
```

有些舊一點的 MCP client 還沒原生支援遠端 HTTP，官方文件也有給 `mcp-remote` 的 JSON 設定當 fallback，底層跑的就是 `npx -y mcp-remote https://mcp.kotzilla.io/mcp`。

接完 OAuth 登入之後，最省事的一步反而是先別急著自己手改 gradle，直接對著 agent 下那句 *"Register this app on Kotzilla and configure the SDK"* 就好，它會自己去掃專案的 package name 跟 DI 框架種類，順便透過 MCP 在 Kotzilla Platform 註冊 app 並生出 `app/kotzilla.json` 這份設定檔。

當然，agent 幫你改完的 gradle 設定還是要自己看過一次。別直接照單全收。

## Gradle、Koin 跟非 Koin 專案的接法差異

拿來做對照驗證的 Now in Android（`kotzilla-codelab-nia`）專案，version catalog（`gradle/libs.versions.toml`）裡面的版本組合是 `kotzilla = "2.3.3"` 配 `koin = "4.2.2"` 跟 `koin-plugin = "1.0.1"`（`io.insert-koin.compiler.plugin`），不過看 `doc.kotzilla.io` 最新文件已經更新到 `kotzilla = "3.0.1"` 了，開新專案的話直接用新版就行。

依賴有分兩種，Compose 專案裝 `io.kotzilla:kotzilla-sdk-compose`，純 View 系統裝 `io.kotzilla:kotzilla-sdk`，plugin 則是掛 `io.kotzilla.kotzilla-plugin`，然後到 `app/build.gradle.kts` 套用 `alias(libs.plugins.kotzilla)`。Koin 專案在 `NiaApplication.kt` 初始化的時候記得 import build 階段自動產生的 `io.kotzilla.generated.*`，再把 `monitoring()` 放到 `startKoin` 區塊的最後面：

```kotlin
import io.kotzilla.generated.*

class NiaApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        startKoin<NiaApplication> {
            // ... 其他 Koin 模組與設定
            monitoring()
        }
    }
}
```

本機想看除錯輸出的話，裡面也能開 `monitoring { onConfig { useDebugLogs = true } }`。

沒用 Koin 的專案也不用為了這個換 DI。

從 `SDK >= 2.3.0` 開始，Hilt、Dagger、Metro 甚至純手刻 DI 都能直接用，SDK 會透過注入進去的 `ContentProvider` 在 app 啟動時自動掛起來，收 crash、ANR、app startup、畫面渲染耗時跟 Compose Nav route。

差別只在 Koin 多了 component 等級的 dependency graph 跟解析耗時追蹤（畢竟 Koin 本來就是同一家維護的，支援深一點也合理）。沒這層拆解的話，有時候看到 `ViewModel` 建立慢，其實不太容易分清楚到底是 DI 注入鏈太深，還是物件建構子自己寫爛。

非 Koin 專案若剛好有用 KSP 編譯期產生程式碼，gradle task 順序有個坑得先避開，要在 build script 補一段確保 `generateKotzillaConfig` 跑在 KSP 前面：

```kotlin
tasks.matching { it.name.startsWith("ksp") }.configureEach {
    dependsOn(tasks.matching { it.name.startsWith("generateKotzillaConfig") })
}
```

少了這段 build 有時候會直接撞牆。

原因我也沒特別去翻 plugin source。反正順它的毛掛上去就能過。

![Kotzilla + AI Agent 除錯與啟動優化流程圖](https://boochlin.com/wp-content/uploads/2026/12/kotzilla-mcp-workflow-diagram.webp)

## 預設抓問題的幾條紅線門檻

SDK 埋進去跑起來之後，後台會直接幫你盯幾條效能紅線，不用自己從頭定義什麼叫慢。主執行緒上的元件卡超過 100 ms 就會被標成 main-thread blocking，畫面渲染或轉場超過 500 ms 算 slow screen 或 slow transition，背景執行緒的元件超過 200 ms 開始告警（超過 400 ms 直接列 critical），至於主執行緒死鎖或卡住超過 4.5 s 就會直接記成 ANR（`Screen Is Not Responding`）。

100 ms 這條線抓得算嚴格，拿來掃冷啟動前的初始化流程剛好。

拿 `kotzilla-codelab-nia` 的基準版（`codelab-1.0`）來跑一輪，報告一拉出來總共有 11 個 issue、3 次 ANR 跟 1 個 crash，冷啟動 P95 跑到 18,613 ms（將近 18.7 秒），P50 也有 16 秒。其中 `MainActivity` 渲染 P95 吃掉 5,900 ms（P50 5.15 秒），`ForYouRoute` P95 是 3,143 ms，而 `MainActivityViewModel` 光是在主執行緒初始化就卡了 P95 5,146 ms。

這數字在開發機隨便按可能只覺得怪怪的，放上線大概直接被客訴。

## 透過 MCP 讓 Agent 挖出五個問題怎麼修

這時候直接叫連上 MCP 的 agent 去拉該版本的問題列表跟對應 trace，不用自己貼 logcat，它就能把 stack trace 跟元件時間軸對起來看。

### InterestsViewModel.kt 啟動直接 crash

第一個 crash 出在 `InterestsViewModel.kt`，它的 init 區塊直接去讀 `savedStateHandle.get<String>("featuredTopicsConfig")`，接著呼叫：

```kotlin
checkNotNull(featuredTopicsConfig) {
    "Featured topics configuration is not available"
}
```

參數沒帶到就直接噴 `IllegalStateException`，外面又被 Koin 包了一層 `InstanceCreationException`。這種 crash SDK 會在下次重新啟動 app 時補上傳，所以測的時候要重開一次才會進後台。

這點很容易漏掉。

### NiaApplication.kt 在 onCreate 硬睡六秒半

冷啟動拉到快 19 秒的最大戰犯在 `NiaApplication.kt`，裡面寫了一個 `warmUpLocalConfiguration()`，在 `Application.onCreate()` 同步呼叫 `Thread.sleep(6_500)`，等於任何 Activity 都還沒開出來之前先原地罰站六秒半。這跟以前寫 [GC 與系統記憶體調校](https://boochlin.com/?p=453) 時碰過的底層毛病很像，本機隨便點兩下有時會被系統快取騙過去，一進冷啟動 trace 就露餡了。

### MainActivityViewModel.kt 擋住主執行緒觸發 ANR

`MainActivityViewModel.kt` 這段從 Kotzilla 拉出來的時間軸看得很清楚，Koin 解析它的依賴其實花不到 10 ms，結果它自己的 init 區塊直接呼叫 `preloadUserSettings()` 做了 `Thread.sleep(5_000)`，直接跨過 4.5 秒的 ANR 門檻把 UI thread 釘死。

這種情況別在 `ViewModel` 建構子或 init 區塊做同步重活，把設定載入搬到 `viewModelScope` 配 `StateFlow`（`stateIn`）非同步吐狀態，讓 constructor 瞬間回傳就行。實務上 ViewModel 建構本來就該越輕越好。

### SyncWorker.kt 把耗時初始化塞在建構子

第四個在 `SyncWorker.kt`，屬於背景執行緒阻塞，有人把 `prepareSyncEnvironment()` 的 `Thread.sleep(2_000)` 塞在 `CoroutineWorker` 的 init 區塊裡，而且這個 worker 還從 `Application.onCreate()` 就跟著排程啟動。把這段初始化搬進 `suspend fun doWork()` 裡面就對了。沒必要塞在建構子裡卡人。

### NavHost 預設 700 ms 轉場卡住互動

最後一個是寫 Compose 很容易忽略的原生預設值，`NavHost` 預設跨頁轉場有 700 ms 的 crossfade，動畫沒播完之前新畫面其實吃不到完整互動（實測體感卡頓大概落在 630 到 680 ms 左右，直接踩過 500 ms 的 slow transition 門檻）。把 `NavHost` 的 `enterTransition` 跟 `exitTransition` 壓成 200 ms：

```kotlin
fadeIn(animationSpec = tween(200))
fadeOut(animationSpec = tween(200))
```

改完切換畫面會跟手很多。

## 驗證一定要跑兩次，把前後數據攤開看

修完升上 `codelab-2.0` 之後重測有個細節要先講，剛裝好新版第一次冷啟動，ART 的 JIT 跟 AOT 編譯還沒穩，時間常常會偏高。

測的時候記得把測試路徑完整跑兩次再讓 MCP 拉報告對比。

實際從 `codelab-1.0` 對比到 `codelab-2.0`，差異非常明顯：`InterestsViewModel` 的 crash 直接歸零，`MainActivity` 的 ANR 從 3 次降到 0 次，渲染 P95 從 5.9 秒掉到 239 ms，`MainActivityViewModel` 原本 5.1 秒的主執行緒阻塞跟 `SyncWorker`（`ListenableWorker`）2.1 秒的背景阻塞全部消失。整條冷啟動時間從原本的 18.7 秒 P95（16 秒 P50）壓到大概 1.6 到 1.8 秒左右，整份報告只剩下 1 個次要 issue，0 ANR、0 crash。

我自己用下來，覺得這套模式最有幫助的地方不是什麼自動寫 code 的黑魔法，而是讓 terminal 裡的 AI agent 真的看得到實機跑出來的時間軸跟紅線告警，不用再一直手動搬運 logcat。

非 Koin 專案記得注意 KSP 的 task 依賴順序就好。

剩下的就先這樣。

有遇到類似冷啟動抓不出原因的專案可以接來試試。

## 參考資料

- https://medium.com/kotzilla/fix-android-crashes-anrs-and-slow-startup-with-your-ai-agent-645ce619208d
- https://doc.kotzilla.io/
- https://github.com/kotzilla-io/kotzilla-codelab-nia
