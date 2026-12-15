# Funny vote APP – 才剛說收工又手癢：拔掉 Hilt 換 Koin 4、Kotzilla 與四層整合測試（九）

上一篇才剛說 [Funny Vote 徹底做完可以關電腦了](https://boochlin.com/?p=1315)，結果沒多久自己又手癢把這支老專案拉回來開刀。

畢竟前面已經拿它走完 Java MVP、Kotlin、Compose、MVI 跟 Firebase 了，平常看大家一直在聊 Koin 4 跟 Kotzilla，自己沒實際換過手總有點癢，與其在公司專案裡找麻煩，拿這支十年的 side project 當實驗田最沒心理負擔。

先交代一下分支時間線免得跟前面搞混。前面第七篇雲端換心把 [800 行 Room 砍掉搬上 Firebase](https://boochlin.com/?p=1313) 是在 `feature/firebase-backend`，而這次這條 [koin-kotzilla-testing 分支](https://github.com/boochlin06/FunnyVote/tree/koin-kotzilla-testing) 則是故意從本地 Room 版的 `modern-android`（`75d8bf9`）切出來動手。原因很單純，不掛 Firebase 的話整包專案離線就能跑全套 in-memory Room 整合測試，也不用在那邊多起一台 Firebase Emulator（懶得搞環境是真的）。

回頭想還蠻好笑的，十年前在 [MVP 改版雜記](https://boochlin.com/?p=320) 裡，我為了學 Dagger 硬啃了 15 小時還被編譯錯誤訊息搞到頭大，後來翻修現代版一路接著用 Dagger Hilt，現在倒好，又親手把它整個拆掉換成 Koin 4。

換的時候我沒選 Koin Annotations，直接手寫純 Constructor DSL（`singleOf` 跟 `viewModelOf`）。都決定把 Hilt 拔掉了，為了 DI 還多掛一層 KSP 在那邊跑 codegen 總覺得沒什麼意思，而且純 DSL 就是普通的 Kotlin 變數，後面寫測試要抽換資料庫模組直接覆寫就行。算是有夠乾脆。

倒是剛拆完一編譯先碰到幾個小插曲。翻舊範例本來還以為 `MainActivity` 外面得包一層 `KoinAndroidContext`，結果 Koin 4.1 已經標成 deprecated 說不用包了，現在會自己吃 `startKoin()`，Activity 完全不用動。另外把整個套件版本拉上來之後，`HomeScreenContent` 原本用的實驗版 `PullToRefreshContainer` 編不過只好換成 `PullToRefreshBox`，Room 的 `fallbackToDestructiveMigration()` 也要補上 `dropAllTables = true`。

升大版好像都這樣。修一修也就過了。

## 把 Hilt 拔乾淨，順手拉齊工具鏈跟 Koin 模組

這次把 `FunnyVoteApplication` 的 `@HiltAndroidApp`、`MainActivity` 的 `@AndroidEntryPoint`，還有 `HomeViewModel`、`VoteDetailViewModel`、`CreateVoteViewModel`、`ProfileViewModel` 跟兩個 Repository 上的 `@HiltViewModel`、`@Singleton`、`@Inject` 全部清掉。因為 Kotzilla SDK 3.0.1 的 Kotlin 2.2 Compose instrumentation 對版本要求比較新，乾脆順手把整套建置環境一起升上來。

```text
# Before (modern-android @ 75d8bf9)
Dagger Hilt 2.51.1 | Kotlin 1.9.24 | Gradle 8.7 | AGP 8.5.0 | Room 2.6.1 | compileSdk 34

# After (koin-kotzilla-testing)
Koin 4.1.1 (io.insert-koin:koin-bom:4.1.1) | Kotzilla SDK 3.0.1
Kotlin 2.2.0 + Compose Compiler Gradle Plugin (org.jetbrains.kotlin.plugin.compose)
Gradle 8.11.1 | AGP 8.7.3 | KSP 2.2.0-2.0.2 | Room 2.7.1
Compose BOM 2025.02.00 | Robolectric 4.14.1 | compileSdk 35
```

模組我切成五個檔：`networkModule`、`databaseModule`、`repositoryModule`、`viewModelModule`，加上一支拿來測 Kotzilla 耗時上限的 `kotzillaDiagnosticsModule`。在 `AppModules.kt` 裡同時留了 List 版跟 `includes` 版。

```kotlin
val appModules = listOf(
    networkModule,
    databaseModule,
    repositoryModule,
    viewModelModule,
    kotzillaDiagnosticsModule
)

val appModule = module {
    includes(
        networkModule,
        databaseModule,
        repositoryModule,
        viewModelModule,
        kotzillaDiagnosticsModule
    )
}
```

`appModules` 給 `startKoin` 用，後面整合測試要抽換單一模組也很順手；`appModule` 則是專門留給靜態驗證一行掃完整棵依賴樹。

`databaseModule` 單獨拆開，後面測 Room 就能整顆換成 in-memory 版本；`networkModule` 把 base URL 跟 timeout 抽成 `QUALIFIER_BASE_URL` 與 `QUALIFIER_NETWORK_TIMEOUT_SEC` 兩個 `named(...)` qualifier，測試要改網址或超時秒數就不用去動 Retrofit 本體。至於 `repositoryModule`，除了 `singleOf` 註冊兩個 Repository，我還順手多塞了一個 `VOTING_SESSION_SCOPE` 配 `VotingSessionTracker`（`bind SessionTracker::class`），既然都當實驗 branch 了，custom scope 跟 interface binding 就順便一起測掉。

一次練完比較省事。

## 接 Kotzilla 3.0.1，但不能讓沒 key 的人編不過

Kotzilla 主要是看 Koin 執行期的依賴解析時間、主執行緒有沒有被重型物件卡住，順便盯冷啟動 TTID 跟 Compose 畫面效能。怎麼去官網建專案下載 `kotzilla.json` 這邊就不浪費篇幅了，照文件點一點很快。

麻煩的是這個 repo 是公開的，`kotzilla.json` 一定要丟進 `.gitignore`，版控只留一份 `kotzilla.json.example`。如果在 `app/build.gradle.kts` 直接寫死 `io.kotzilla.kotzilla-plugin`，別人 clone 下來沒放金鑰或離線跑 ci，build 會直接卡在憑證檢查過不去，所以我自己在 gradle 裡多補了一段檔案判斷。

```kotlin
val kotzillaConfigFile = file("kotzilla.json")
val isKotzillaDisabledByProp = project.findProperty("kotzilla.disabled")?.toString()?.toBoolean() == true
val isKotzillaConfigured = kotzillaConfigFile.exists() && !isKotzillaDisabledByProp
val isDiagnosticDemoEnabled = project.findProperty("kotzilla.diagnosticDemo")?.toString()?.toBoolean() == true

if (isKotzillaConfigured) {
    apply(plugin = "io.kotzilla.kotzilla-plugin")
}

// 寫進 android.defaultConfig 讓程式碼與測試讀取狀態
buildConfigField("boolean", "KOTZILLA_CONFIGURED", isKotzillaConfigured.toString())
buildConfigField("boolean", "KOTZILLA_DIAGNOSTIC_DEMO", isDiagnosticDemoEnabled.toString())
```

沒偵測到 `kotzilla.json` 就直接跳過 plugin 進離線模式，不過 dependencies 還是留著 `implementation("io.kotzilla:kotzilla-sdk:3.0.1")`。

至少沒 key 的人拉下來不會第一秒就紅字。

至於 `FunnyVoteApplication` 初始化長這樣（`Level` 記得 import Koin 的 `org.koin.core.logger.Level`，不要手滑選成 `java.util.logging.Level`）。

```kotlin
import android.app.Application
import com.heaton.funnyvote.di.appModules
import io.kotzilla.sdk.analytics.koin.analytics
import org.koin.android.ext.koin.androidContext
import org.koin.android.ext.koin.androidLogger
import org.koin.core.KoinApplication
import org.koin.core.context.GlobalContext
import org.koin.core.context.startKoin
import org.koin.core.logger.Level

open class FunnyVoteApplication : Application() {

    override fun onCreate() {
        super.onCreate()
        if (GlobalContext.getOrNull() == null) {
            initKoin()
        }
    }

    protected open fun shouldEnableKotzilla(): Boolean = BuildConfig.KOTZILLA_CONFIGURED

    protected open fun initKoin() {
        startKoin {
            androidLogger(if (BuildConfig.DEBUG) Level.DEBUG else Level.ERROR)
            androidContext(this@FunnyVoteApplication)
            modules(appModules)
            configureKotzillaIfAvailable()
        }
    }

    protected open fun KoinApplication.configureKotzillaIfAvailable() {
        if (shouldEnableKotzilla()) {
            analytics()
        }
    }
}
```

`analytics()` 記得擺在 `startKoin` 最尾端，放前面容易撞到模組還沒載完的順序問題。外面包那層 `GlobalContext.getOrNull() == null` 則是防 Robolectric 跑多個 test class 重複進 `onCreate()`，沒擋這行的話測試會一直噴 `KoinApplicationAlreadyStartedException`。

我另外在 `kotzillaDiagnosticsModule` 寫了 `KotzillaDiagnosticConfig`、`DependencyPerformanceTracker` 跟 `SlowStartupDemoComponent`，平常完全不會觸發，只有建置帶 `-Pkotzilla.diagnosticDemo=true` 才會故意 sleep 120ms，拿來在 Console 現場看哪個元件拖太久，順便也能拿來寫測試卡 50ms 上限。

## 四層整合測試怎麼排（而且不開模擬器）

拆掉 Hilt 換 Koin 最常被人嘴的就是少了編譯期檢查，跑起來才炸掉很煩。為了把這塊補齊，我這次一口氣多寫了 18 個整合測試，全部放在 `test/` 搭 Robolectric 4.14.1 跑，加上原本就有的 15 個單元測試（3 個 `NgramUtilTest`，其餘 12 個都是用 MockK 測的 ViewModel）湊起來 33 個，`androidTest` 那邊另外留了一支實機範本。

重點是不開模擬器就能跑完。

### Layer 1：用 `androidVerify()` 靜態掃依賴圖

`KoinModuleVerificationTest` 專門防 Koin 漏註冊。像 `networkModule` 這種純 Kotlin 模組直接跑 `networkModule.verify(extraTypes = listOf(String::class, Long::class))` 就行，但整顆 `appModule` 裡混了 Android `Context` 跟 `VoteDetailViewModel` 的 `SavedStateHandle`，拿純 JVM 的 `verify()` 會過不了，要改呼叫 `koin-android-test` 的 `androidVerify()`。

```kotlin
@OptIn(KoinExperimentalAPI::class)
class KoinModuleVerificationTest {

    @Test
    fun `verify entire FunnyVote Koin dependency graph with androidVerify`() {
        appModule.androidVerify(
            injections = injectedParameters(
                definition<VotingSessionTracker>(String::class)
            )
        )
    }

    @Test
    fun `verify standalone networkModule without Android framework types`() {
        networkModule.verify(extraTypes = listOf(String::class, Long::class))
    }
}
```

`VotingSessionTracker` 的 `voteCode: String` 是執行期靠 `parametersOf` 傳進去的，所以我用 `injectedParameters(definition<VotingSessionTracker>(String::class))` 單獨放行，沒有把整個 `String::class` 丟進全域 `extraTypes`，免得以後別的類別漏註冊 `String` 也被糊弄過去。同一個檔案裡我還故意塞了一個反例測試，只註冊 `VoteRepository` 卻漏掉 `VoteDao`，確認它真的會噴 `MissingKoinDefinitionException`。沒看過紅燈的驗證測試寫起來真的沒安全感。

### Layer 2：Koin 容器組裝跟 Kotzilla 耗時檢查

`KoinContainerIntegrationTest` 用 `KoinTestRule` 配 `MockProviderRule.create { mockkClass(it, relaxed = true) }` 在純 JVM 真的把 Koin 容器起起來測。裡面主要盯四件事：用 `loadKoinModules` 動態覆寫 `QUALIFIER_BASE_URL` 跟 `QUALIFIER_NETWORK_TIMEOUT_SEC` 確認 Retrofit 與 OkHttp 立刻吃新設定（測完記得 `unloadKoinModules`）、先 `declareMock<VoteRepository>()` 再讓 Koin 組出 `HomeViewModel`、透過 `parametersOf(SavedStateHandle(...))` 注入 `VoteDetailViewModel` 驗證密碼鎖，還有確認 `VOTING_SESSION_SCOPE` 在同 scope 共享同一顆 `SessionTracker`、跨 scope 隔離、`scope.close()` 後重開會換新的 `sessionId`。

旁邊另外拆了一支 `KotzillaDiagnosticsIntegrationTest`，把 Kotzilla 線上效能預算的概念先搬進 JVM 測試裡當範本：預設模式解析 `SlowStartupDemoComponent` 不能超過 50ms，開啟診斷開關就要被 `DependencyPerformanceTracker` 抓出來，順便驗 `resolvedOnMainThread` 跟 `BuildConfig` 離線設定。只要有掛上 `DependencyPerformanceTracker` 或寫進預算測試的依賴超時，在 ci 就會先被擋下來。

這招滿實用的。

### Layer 3：換成 In-Memory Room 跑真實資料流

`KoinRoomEndToEndIntegrationTest` 用 Robolectric 4.14.1 配一個空白的 `KoinTestApplication`，免得 Manifest 裡的 `FunnyVoteApplication` 搶先開到正式磁碟 db。測試前自己 `startKoin`，把 `databaseModule` 換成 `inMemoryDatabaseModule`、`networkModule` 換成 `fakeNetworkModule`，剩下 `repositoryModule` 跟 `viewModelModule` 全跑正式 code。

```kotlin
val inMemoryDatabaseModule = module {
    single<AppDatabase> {
        Room.inMemoryDatabaseBuilder(
            androidContext(),
            AppDatabase::class.java
        )
            .allowMainThreadQueries()
            .build()
    }
    single<VoteDao> { get<AppDatabase>().voteDao() }
    single<UserDao> { get<AppDatabase>().userDao() }
}
```

三個 test case 分別跑首頁自動塞種子資料加收藏寫入、跨畫面拿 `CreateVoteViewModel` 建一筆密碼為 `"2026"` 的私密複選投票寫進 Room 再交給 `VoteDetailViewModel` 解鎖送出確認票數加一，以及 `ProfileViewModel` 同時吃 `UserRepository` 跟 `VoteRepository` 的暱稱儲存跟統計。

資料層完全沒 mock。

### Layer 4：Compose UI 直接吃預設 `koinViewModel()` 跟 `androidTest` 範本

`KoinComposeUiIntegrationTest` 直接在 Robolectric 用 `createComposeRule()` 跑 `HomeScreen`、`CreateVoteScreen`、`VoteDetailScreen`，不從外面塞 fake ViewModel，讓畫面自己走預設參數 `koinViewModel()` 跟 `koinViewModel(key = voteCode)` 去跟容器要物件。

另外在 `androidTest` 留了一支 `KoinInstrumentedIntegrationTest`（`AndroidJUnit4`），示範真的跑在實機或模擬器、`FunnyVoteApplication` 已經啟動 Koin 的情況下，怎麼在 `@Before` 用 `loadKoinModules(instrumentedInMemoryDbModule)` 熱插拔覆寫成記憶體資料庫，測完再 `unloadKoinModules`，才不會把手機原本的資料洗掉。

## 跑測試實際踩到的三個坑（還順手抓出原本的 bug）

剛把 Layer 3 跟 Layer 4 寫完第一次跑 `./gradlew testDebugUnitTest`，6 個 Robolectric 測試全部 Timeout。33 個測試直接掛了 6 個。

第一個撞到的是 Robolectric 主執行緒 Looper 預設在 `PAUSED` 模式。Layer 3 我直接用 `runBlocking` 卡在主執行緒等 `viewModelScope` 的 `StateFlow`，Room 在背景查完把結果 post 回 MainLooper 卻動彈不得，log 還直接吐一行 `Main looper has queued unexecuted runnables`。後來 Layer 3 掛上 `MainDispatcherRule` 把 `Dispatchers.Main` 導向 `UnconfinedTestDispatcher`，Layer 4 在 `composeTestRule.waitUntil` 裡順手呼叫 `ShadowLooper.idleMainLooper()` 推掉佇列就解了，6 個失敗馬上掉到剩 2 個（`HomeScreen` 跟 `VoteDetailScreen`）。

再來是 `HomeScreen` 切「最新上架」分頁一直找不到要驗的卡片。翻了半天才知道 Robolectric 預設虛擬螢幕只有 `320x470dp`，頂部 `PromotionCarousel` 加第一張卡片就把螢幕塞滿了，`LazyColumn` 根本還沒去 compose 下面的 item。搞不太懂它預設幹嘛給這麼小的尺寸，反正補上標準手機尺寸的 qualifiers 就過了。

```kotlin
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi", application = KoinTestApplication::class)
class KoinComposeUiIntegrationTest : KoinTest {
    // ...
}
```

到這裡 33 個測試過了 32 個，剩最後一個 `VoteDetailScreen` 畫面一直停在查無投票。

往裡面追，竟然揪出原本 `modern-android` 裡 `VoteDetailViewModel` 早就藏著的 race condition。因為測試直接渲染 `VoteDetailScreen(voteCode = "vote_001")` 沒走 NavHost，`SavedStateHandle` 一開始沒值，init 會先開一條查詢 `"vote_default"` 的 Room Flow；緊接著 `LaunchedEffect(voteCode)` 發出 `InitWithVoteCode("vote_001")` 又開第二條 `viewModelScope.launch` 去 collect `"vote_001"`，但我當初忘了把前一個 Job 存起來 cancel，兩條 Flow 同時活著，結果 `"vote_default"` 慢半拍回傳 `null` 直接把剛查回來的 `"vote_001"` 蓋掉。

順手點開 `HomeViewModel` 看了一眼，切 tab 跟搜尋那邊也是一樣沒 cancel 前一個 Job。

還好有順便看。

後來兩個 ViewModel 都補了 `loadDetailJob?.cancel()` 跟 `loadVotesJob?.cancel()`，另外在 `VoteDetailViewModel` 切換 `voteCode` 時順手重設 `isUnlocked`，並於它的 `.catch` 補上 `CancellationException` 重拋防呆。

```kotlin
private var loadDetailJob: Job? = null

private fun loadVoteDetail(code: String) {
    loadDetailJob?.cancel()
    loadDetailJob = viewModelScope.launch {
        _uiState.update { it.copy(isLoading = true) }
        repository.getVoteDetail(code)
            .catch { e ->
                if (e is CancellationException) throw e
                _uiState.update { it.copy(isLoading = false, errorMessage = e.message) }
            }
            .collect { details ->
                _uiState.update { current ->
                    current.copy(
                        isLoading = false,
                        voteWithDetails = details,
                        isUnlocked = details?.vote?.isNeedPassword != true || current.isUnlocked
                    )
                }
            }
    }
}
```

修完重跑，33 個測試 10 秒全綠，`assembleDebug` 跟 `assembleDebugAndroidTest` 也都過了。以前全用 MockK 測的時候 `flowOf(...)` 瞬間回完根本碰不到這個洞，換成 in-memory Room 跑一遍反倒先幫正式 code 抓了一隻真的 bug。算是有賺到。

這比一直盯著 mock 假綠燈有意義多了。

小專案其實留 `androidVerify()` 跟 in-memory Room 這兩層就很夠用了。至於 Funny Vote 還有沒有第十篇，現在我也不敢再把話說死說要做完了，哪天看到什麼新框架手癢大概還是會把它翻出來開刀。

參考資料：
- [Koin Documentation – Testing & Verify](https://insert-koin.io/docs/reference/koin-test/verify/)
- [Kotzilla Platform & SDK Documentation](https://doc.kotzilla.io/)
- [FunnyVote Repository (koin-kotzilla-testing)](https://github.com/boochlin06/FunnyVote/tree/koin-kotzilla-testing)
