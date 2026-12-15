# Something Record - 技術部落格分類與專題體系（Taxonomy Architecture v2.0）

> 本文件定義 Boochlin 技術隨筆全集（82 篇硬核技術文章）的最新「三維正交檢索架構」：
> 1. **Category（主分類）**：全站 5 大技術領域，每篇文章僅指定單一主領域。
> 2. **Series（專題連載）**：精選 9 大真實推演系列；非系列獨立文章則明確為 `null`。
> 3. **Tag（技術標籤）**：嚴格標準化全小寫英文 kebab-case，每篇 3~4 個具備高檢索價值之硬核標籤。

---

## 一、 5 大縱向主領域分類（Categories）

| # | 英文 Slug | 分類名稱 | 篇數 | 領域定位與涵蓋範圍 |
| :-: | :--- | :--- | :-: | :--- |
| 1 | `edge-ai-spatial` | **邊緣 AI 與空間感知** | 19 | 高通受限硬體極限榨汁、Linux 核心調校、零拷貝向量運算、ToF 3D 空間點雲、SLAM NDT 雷達定位與工控物聯網。 |
| 2 | `modern-android` | **現代 Android 架構與渲染** | 18 | Jetpack Compose 渲染管線與重組防護、Kotlin 協程切換與字節碼展開、當代架構邊界 (SOC) 與 Hilt 依賴注入。 |
| 3 | `aosp-framework` | **AOSP 系統底層與多媒體** | 15 | 相機 HAL3 管道化模型、AOSP 原生硬體服務拆解 (AIDL/AudioFocus)、RRO 運行期資源覆蓋與執行緒治理架構反思。 |
| 4 | `production-diagnostics` | **生產排障、渲染調校與交付** | 10 | Systrace 系統掉幀診斷、RecyclerView 巢狀滑動衝突、軟鍵盤遮擋佈局、Fragment 重建地雷與 Android CTS 認證失敗排障。 |
| 5 | `software-craftsmanship` | **軟體工程哲學與演進史** | 20 | Clean Code 大師心法、Funny Vote 獨立產品演進史、早期技術生態演進活化石 (Retrofit/Volley/GreenDAO/ButterKnife)。 |

---

## 二、 9 大真實連載專題系列（Series）

| # | 專題 Slug | 專題名稱 | 篇數 | 專題核心脈絡與範疇 |
| :-: | :--- | :--- | :-: | :--- |
| 1 | `series-edge-ai-qm215` | **《爛裝置想跑 AI》旗艦實錄** | 18 | 高通 QM215 四核 A53 + 2GB RAM 從系統裁剪到 3D 視覺之 18 篇全集 |
| 2 | `series-compose-internals` | **Jetpack Compose 渲染機制深水區** | 4 | 三階段渲染管線、衍生狀態計算、@Stable 重組合約與 Modifier 調優 |
| 3 | `series-kotlin-under-the-hood` | **Kotlin 語言底層與非同步併發** | 7 | 協程切換開銷、搜尋任務防抖防競態、inline 字節碼展開與初始化陷阱 |
| 4 | `series-modern-architecture` | **現代 Android 架構設計與邊界治理** | 7 | viewModelScope 職責分離、SupervisorJob 異常邊界、Hilt 依賴注入與 CreationExtras |
| 5 | `series-camera-hal3` | **Android 相機架構演進三部曲** | 3 | 從經典 Camera 1 到現代 Camera 2 HAL3 管道化模型完整演進 |
| 6 | `series-fmradio-aosp` | **AOSP 原生 FMRadio 系統服務拆解** | 5 | 跨進程 AIDL、底層 Service 生命週期、音訊焦點搶佔與中斷復原 |
| 7 | `series-funny-vote` | **獨立產品 Funny Vote 架構演進史** | 3 | 獨立 App 從零到一上線、Java MVP 解耦到全站遷移 Kotlin 實錄 |
| 8 | `series-clean-code` | **代碼整潔與軟體工匠研讀筆記** | 3 | Clean Code 命名與函式邊界、The Clean Coder 專業承諾心法 |
| 9 | `series-legacy-orm` | **早期 Android SQLite ORM 實戰演進** | 3 | GreenDAO 1 到 GreenDAO 3 的實體生成、查詢效能與預設值陷阱 |

> 其餘 29 篇文章均為獨立專文，`series` 明確設定為 `null`，拒絕任何凑數硬拼。

---

## 三、 標籤池標準化規範（Tag Vocabulary Standard）

1. **命名格式**：一律採用全小寫英文連字號（`kebab-case`），嚴禁中英夾雜或空格。
2. **剔除空泛廢詞**：徹底廢棄 `android`、`lib`、`book`、`software`、`老文`、`整理` 等不具備檢索鑑別力之標籤。
3. **高復用技術詞典**：建立跨文章的二維技術檢索網，常見高復用標籤涵蓋：`simd-neon`、`direct-buffer`、`time-of-flight`、`jetpack-compose`、`kotlin-coroutines`、`aosp-framework`、`camera-hal3`、`systrace`、`clean-code`、`legacy-migration` 等。

---

## 四、 全站 82 篇文章精確分類對照總表

| # | PID | 文章標題 | 主領域 (Category) | 專題 (Series) | 標準化技術標籤 (Tags) |
| :-: | :-: | :--- | :--- | :--- | :--- |
| 1 | **1101** | 《爛裝置想跑 AI》全系列架構導覽：百元晶片的極限壓榨與破局地圖 | `edge-ai-spatial` | `series-edge-ai-qm215` | `edge-ai`, `qm215`, `architecture-design`, `embedded-linux` |
| 2 | **401** | Android 爛裝置想跑人臉辨識0 – 到底有多爛？ | `edge-ai-spatial` | `series-edge-ai-qm215` | `qm215`, `arm-cortex-a53`, `hardware-bottleneck`, `edge-ai` |
| 3 | **461** | Android 爛裝置想跑人臉辨識1 – 評估第一 | `edge-ai-spatial` | `series-edge-ai-qm215` | `memory-profiling`, `smaps`, `hardware-benchmark`, `bom-cost` |
| 4 | **416** | Android 爛裝置想跑人臉辨識2 – 記憶體優化：無用系統服務徹底剔除 | `edge-ai-spatial` | `series-edge-ai-qm215` | `system-slimming`, `init-rc`, `aosp-services`, `memory-optimization` |
| 5 | **418** | Android 爛裝置想跑人臉辨識3 – 系統優化：ZRAM, SWAP, KSM 擴張最大值 | `edge-ai-spatial` | `series-edge-ai-qm215` | `zram-swap`, `linux-kernel-tuning`, `ksm`, `memory-compression` |
| 6 | **431** | Android 爛裝置想跑人臉辨識4 – 記憶體控場師LMKD | `edge-ai-spatial` | `series-edge-ai-qm215` | `lmkd`, `pressure-stall-info`, `oom-killer`, `process-supervision` |
| 7 | **453** | Android 爛裝置想跑人臉辨識5 – GC 是唯一會關心你 OOM 的好人 | `edge-ai-spatial` | `series-edge-ai-qm215` | `garbage-collection`, `art-runtime`, `allocation-rate`, `zero-allocation` |
| 8 | **912** | Android 爛裝置想跑人臉辨識6 – 三路高頻影像流：三倍蓋亞，趕快 GC | `edge-ai-spatial` | `series-edge-ai-qm215` | `zero-copy`, `direct-buffer`, `camera-pipeline`, `bitmap-pool` |
| 9 | **933** | Android 爛裝置想跑人臉辨識 – GC Thrashing 思路補充 | `edge-ai-spatial` | `series-edge-ai-qm215` | `gc-thrashing`, `finalizer-reference`, `thread-scheduling`, `memory-leak` |
| 10 | **895** | Android 爛裝置想跑人臉辨識7 – 物理世界需要 watchdog | `edge-ai-spatial` | `series-edge-ai-qm215` | `watchdog`, `hardware-reliability`, `process-supervision`, `high-availability` |
| 11 | **952** | Android 爛裝置想跑人臉辨識8 – YUV_420_888 還能怎樣加速：QFastCV | `edge-ai-spatial` | `series-edge-ai-qm215` | `qualcomm-fastcv`, `yuv-conversion`, `jni-zero-copy`, `simd-acceleration` |
| 12 | **1006** | Android 爛裝置想跑人臉辨識 番外篇 – 從 50ms 到 3ms：ARM NEON、FastCV 與記憶體極限榨汁指南 | `edge-ai-spatial` | `series-edge-ai-qm215` | `simd-neon`, `cache-blocking`, `latency-hiding`, `assembly-optimization` |
| 13 | **943** | Android 爛裝置想跑人臉辨識9 – 兄弟齊心，軟硬兼施：ARM Compute Library (ACL) | `edge-ai-spatial` | `series-edge-ai-qm215` | `arm-compute-library`, `sgemm`, `matrix-multiplication`, `simd-neon` |
| 14 | **968** | Android 爛裝置想跑人臉辨識10 – 雙鏡頭的時空修羅場：RGB 與 ToF | `edge-ai-spatial` | `series-edge-ai-qm215` | `dual-camera-sync`, `sensor-fusion`, `timestamp-alignment`, `time-of-flight` |
| 15 | **997** | Android 爛裝置想跑人臉辨識11 – ToF RAW12 轉 3D 點雲 | `edge-ai-spatial` | `series-edge-ai-qm215` | `time-of-flight`, `raw12-unpacking`, `simd-neon`, `point-cloud` |
| 16 | **1010** | Android 爛裝置想跑人臉辨識12 – 說到底還是一台 IOT：WebSocket 篇 | `edge-ai-spatial` | `series-edge-ai-qm215` | `websocket-iot`, `offline-sync`, `sqlite-optimization`, `cursorwindow-limit` |
| 17 | **1015** | Android 爛裝置想跑人臉辨識13 – 為了幾乎不會用到的功能需要大改特改的 WebRTC | `edge-ai-spatial` | `series-edge-ai-qm215` | `webrtc-stream`, `frame-dispatcher`, `camera-hal3`, `nat-traversal` |
| 18 | **1118** | Android 爛裝置想跑人臉辨識14 – 門禁機當 BLE Peripheral 的現場踩坑記 | `edge-ai-spatial` | `series-edge-ai-qm215` | `ble-peripheral`, `gatt-server`, `packet-fragmentation`, `iot-provisioning` |
| 19 | **650** | Compose 三階段渲染管線 | `modern-android` | `series-compose-internals` | `compose-pipeline`, `single-pass-layout`, `measure-and-layout`, `draw-phase` |
| 20 | **713** | Jetpack Compose: 何時該用 derivedStateOf？ | `modern-android` | `series-compose-internals` | `derived-state`, `state-management`, `recomposition-optimization`, `snapshot-state` |
| 21 | **820** | @Immutable @Stable 如果 immutableList 內包含 list ．這樣會造成 recompstion 嗎？ | `modern-android` | `series-compose-internals` | `immutable-stable`, `recomposition-optimization`, `compose-compiler`, `data-class` |
| 22 | **653** | Modifier 效能 Draw 啥比較好：drawBehind , drawWithContent,drawWithCache | `modern-android` | `series-compose-internals` | `drawwithcache`, `compose-drawing`, `graphics-performance`, `render-optimization` |
| 23 | **667** | Thread 和 Coroutine 的理解 | `modern-android` | `series-kotlin-under-the-hood` | `kotlin-coroutines`, `context-switch`, `jvm-threading`, `concurrency-primitives` |
| 24 | **649** | Kotlin 如何預防 Launch 連發，搜尋任務 | `modern-android` | `series-kotlin-under-the-hood` | `debounce`, `flow-concurrency`, `coroutine-cancellation`, `race-condition` |
| 25 | **655** | inline, noinline, crossinline：存在即合理 | `modern-android` | `series-kotlin-under-the-hood` | `inline-functions`, `bytecode-optimization`, `higher-order-functions`, `lambda-allocation` |
| 26 | **778** | lateinit vs lazy | `modern-android` | `series-kotlin-under-the-hood` | `lateinit-lazy`, `delegated-properties`, `thread-safety`, `property-initialization` |
| 27 | **765** | Difference between constructors and init in kotlin | `modern-android` | `series-kotlin-under-the-hood` | `kotlin-constructors`, `init-execution-order`, `class-initialization`, `kotlin-oop` |
| 28 | **639** | kotlin init 前初始化屬性會發生啥事 | `modern-android` | `series-kotlin-under-the-hood` | `init-trap`, `coroutine-dispatch`, `main-looper-queue`, `initialization-race` |
| 29 | **632** | id(“org.kotlin.xxxx”) version “2.1.0” apply false  這不要你還特地寫上去啊？. | `modern-android` | `series-kotlin-under-the-hood` | `gradle-kotlin-dsl`, `plugin-management`, `build-system`, `dependency-resolution` |
| 30 | **634** | viewModelScope vs rememberCoroutineScope 其實沒啥好 versus ，就是 SOC 職責分離 | `modern-android` | `series-modern-architecture` | `coroutine-scope`, `viewmodel-scope`, `separation-of-concerns`, `lifecycle-aware` |
| 31 | **672** | SupervisorJob 不就是 viewModelScope嗎？ | `modern-android` | `series-modern-architecture` | `supervisor-job`, `exception-handling`, `structured-concurrency`, `coroutine-cancellation` |
| 32 | **802** | Hilt 指南 組內分享 | `modern-android` | `series-modern-architecture` | `hilt-di`, `dependency-injection`, `modular-architecture`, `dagger-code-gen` |
| 33 | **636** | 麻煩 ViewModelProvider.Factory 你了，因為系統不讓我直接 new 一個 ViewModel | `modern-android` | `series-modern-architecture` | `viewmodel-factory`, `viewmodel-lifecycle`, `factory-pattern`, `jetpack-viewmodel` |
| 34 | **624** | fun GameScreen(gameViewModel: GameViewModel = GameViewModel()) 這樣寫有啥問題？ | `modern-android` | `series-modern-architecture` | `composable-anti-patterns`, `dependency-inversion`, `viewmodel-injection`, `preview-testing` |
| 35 | **783** | handle all repostiory operation  that out of Composable/ViewModel scope | `modern-android` | `series-modern-architecture` | `clean-architecture`, `repository-pattern`, `application-scope`, `offline-operations` |
| 36 | **641** | CreationExtras.inventoryApplication() 這有點跳 | `modern-android` | `series-modern-architecture` | `creation-extras`, `jetpack-lifecycle`, `viewmodel-instantiation`, `decoupling` |
| 37 | **1022** | 說到底沒有吐槽以前自己寫的 code 代表你沒進步-ThreadPoolManager 的原罪 | `aosp-framework` | *null* | `thread-pool`, `architectural-debt` |
| 38 | **115** | Naming threads and thread pools of ExecutorService | `aosp-framework` | *null* | `executorservice`, `thread-pool`, `observability` |
| 39 | **44** | Android runtime resource overlay | `aosp-framework` | *null* | `runtime-resource-overlay`, `aosp-framework` |
| 40 | **41** | Android 實作 data/control  分離 – createPackageContext() | `aosp-framework` | *null* | `createpackagecontext`, `security-sandbox` |
| 41 | **75** | Android home screen life cycle. | `aosp-framework` | *null* | `activity-lifecycle`, `intent-filter`, `aosp-framework` |
| 42 | **122** | Java reflection in Android －fast scroll bar in list view / dynamic load apk. | `aosp-framework` | *null* | `java-reflection`, `dynamic-loading` |
| 43 | **180** | Android Nougat introduction (一) | `aosp-framework` | *null* | `android-nougat`, `android-runtime` |
| 44 | **51** | Analyzing UI Performance with Systrace | `production-diagnostics` | *null* | `systrace` |
| 45 | **40** | Chrome dev tool for android –  steho | `production-diagnostics` | *null* | `stetho`, `chrome-devtools`, `network-inspection`, `sqlite` |
| 46 | **74** | Android Intents with Chrome | `production-diagnostics` | *null* | `chrome-custom-tabs`, `intent-navigation` |
| 47 | **772** | Communicate with fragments | `production-diagnostics` | *null* | `fragment-communication`, `interface-callback`, `activity-lifecycle`, `state-restoration` |
| 48 | **254** | Android issue – Avoid non-default constructors in fragments | `production-diagnostics` | *null* | `fragment-lifecycle`, `state-restoration` |
| 49 | **263** | Android issue – UI佈局被鍵盤擋住 | `production-diagnostics` | *null* | `window-soft-input-mode`, `window-insets` |
| 50 | **169** | How to use RecyclerView inside NestedScrollView? | `production-diagnostics` | *null* | `recyclerview`, `nested-scrollview`, `touch-event-dispatch` |
| 51 | **262** | Android AppIntro Proguard issue. | `production-diagnostics` | *null* | `proguard` |
| 52 | **55** | Android Local build- use third parity lib. | `production-diagnostics` | *null* | `gradle-dependencies`, `gradle` |
| 53 | **46** | Android CTS Fail – cant remove external folder | `production-diagnostics` | *null* | `android-cts` |
| 54 | **20** | Android Camera analyze (一) – Camera 1 Architecture | `aosp-framework` | `series-camera-hal3` | `camera1-legacy`, `camera-service`, `client-server-ipc`, `aosp-multimedia` |
| 55 | **27** | Android Camera analyze (二) – Camera 2 Introduction. | `aosp-framework` | `series-camera-hal3` | `camera2-hal3`, `pipeline-model`, `asynchronous-capture`, `capturerequest` |
| 56 | **30** | Android Camera analyze (三) – How to create Camera 2. | `aosp-framework` | `series-camera-hal3` | `camera2-session`, `surface-target`, `camera-device-callback`, `camera-pipeline` |
| 57 | **8** | FMRadio 開發筆記 （一）-概論 | `aosp-framework` | `series-fmradio-aosp` | `aosp-framework`, `fmradio-architecture`, `hardware-hal`, `system-service` |
| 58 | **5** | FMRadio 開發筆記 （二）- FMRadioMain | `aosp-framework` | `series-fmradio-aosp` | `service-connection`, `ipc-binder`, `activity-lifecycle`, `service-binding` |
| 59 | **13** | FMRadio 開發筆記 （三）- FMRadioService | `aosp-framework` | `series-fmradio-aosp` | `background-service`, `hardware-control`, `ipc-binder`, `state-machine` |
| 60 | **14** | FMRadio 開發筆記 （四）- AlterActivity | `aosp-framework` | `series-fmradio-aosp` | `audio-focus`, `audiomanager`, `interruption-handling`, `media-playback` |
| 61 | **17** | FMRadio 開發筆記 （五）- Other | `aosp-framework` | `series-fmradio-aosp` | `broadcast-receiver`, `hardware-peripheral`, `headset-detection`, `system-broadcast` |
| 62 | **289** | Funny Vote 開發雜記 | `software-craftsmanship` | `series-funny-vote` | `product-bootstrapping`, `prototype-design`, `side-project`, `google-play-policy` |
| 63 | **320** | Funny vote APP -MVP 更新雜記 | `software-craftsmanship` | `series-funny-vote` | `mvp-pattern`, `architectural-refactoring`, `legacy-migration`, `code-decoupling` |
| 64 | **334** | Funny vote APP -MVP Kotlin 改版雜記 | `software-craftsmanship` | `series-funny-vote` | `kotlin-migration`, `language-interop`, `codebase-modernization`, `refactoring` |
| 65 | **271** | SLAM Note – NDT_TKU | `edge-ai-spatial` | *null* | `lidar-slam`, `ndt-algorithm`, `pointcloud-registration`, `robotics` |
| 66 | **136** | React Native 學習筆記 | `software-craftsmanship` | *null* | `react-native` |
| 67 | **150** | React native Native android module – my god , many issue. | `software-craftsmanship` | *null* | `react-native-bridge`, `react-native` |
| 68 | **247** | Retrofit 2 — How to Upload Files and Parameter list to Server | `software-craftsmanship` | *null* | `retrofit2`, `network-protocols`, `http-client` |
| 69 | **87** | Android volley customize request : gzip and gson. | `software-craftsmanship` | *null* | `volley-library`, `network-protocols`, `data-serialization`, `legacy-migration` |
| 70 | **226** | GreenDao 3 Introduction | `software-craftsmanship` | `series-legacy-orm` | `greendao-3`, `sqlite-orm`, `code-generation`, `database-crud` |
| 71 | **85** | Android ORM Library- Green DAO（一） introduction | `software-craftsmanship` | `series-legacy-orm` | `greendao-legacy`, `orm-benchmark`, `sqlite-performance`, `legacy-architecture` |
| 72 | **92** | Android ORM Library – Green DAO（二）Question: Why can’t set default value for entities | `software-craftsmanship` | `series-legacy-orm` | `sqlite-default-value`, `orm-gotchas`, `schema-migration`, `primitive-wrappers` |
| 73 | **238** | Android ButterKnife introduction | `software-craftsmanship` | *null* | `butterknife`, `legacy-migration` |
| 74 | **111** | Facebook api on Android : Login FB AP on device , but account manager not show. | `software-craftsmanship` | *null* | `third-party-sdk` |
| 75 | **164** | Google Analytics Individual Qualification(GAIQ) GET ! | `software-craftsmanship` | *null* | `gaiq-certification`, `google-analytics`, `telemetry-analytics`, `professionalism` |
| 76 | **129** | Android google analyze 使用教學(一) 初始化 | `software-craftsmanship` | *null* | `google-analytics-sdk`, `telemetry-analytics`, `telemetry` |
| 77 | **84** | Android studio release jar by gradle | `software-craftsmanship` | *null* | `gradle` |
| 78 | **98** | Clean code: 無瑕的程式碼 – 書摘心得（一） | `software-craftsmanship` | `series-clean-code` | `clean-code`, `naming-conventions`, `single-responsibility`, `refactoring-principles` |
| 79 | **101** | Clean code: 無瑕的程式碼 – 書摘心得（二） | `software-craftsmanship` | `series-clean-code` | `error-handling`, `unit-testing`, `clean-architecture`, `software-craftsmanship` |
| 80 | **140** | The Clean coder: 無瑕的程式碼 番外篇 – 書摘心得 | `software-craftsmanship` | `series-clean-code` | `professionalism`, `software-craftsmanship`, `effort-estimation`, `career-growth` |
| 81 | **53** | 約爾趣談軟體-筆記 | `software-craftsmanship` | *null* | `joel-on-software`, `debugging-methodology`, `software-craftsmanship` |
| 82 | **79** | Android 好文整理 | `software-craftsmanship` | *null* | `software-craftsmanship`, `architecture-design`, `legacy-migration` |

---

## 五、 9 大系列專題技術因果鏈與關聯網絡（Series Correlation Network）

> 本章節定義系列文章間的實質技術因果鏈與延伸閱讀相依性，由內文深度研讀提煉，非空泛同類推薦。

### 專題：《爛裝置想跑 AI》旗艦實錄 (QM215 18 篇) (`series-edge-ai-qm215`)

| PID | 文章標題 | 專屬技術標籤 | 技術關聯文章 (Related PIDs) | 關聯因果鏈說明 (Relation Reason) |
| :-: | :--- | :--- | :--- | :--- |
| **1101** | 《爛裝置想跑 AI》全系列架構導覽：百元晶片的極限壓榨與破局地圖 | `edge-ai`, `qm215`, `architecture-design`, `embedded-linux` | **PID 401** (Android 爛裝置想跑人臉辨...)<br/>**PID 461** (Android 爛裝置想跑人臉辨...) | 系列全景導覽，定義 QM215 極限壓榨邊界，直接導引至硬體極限與評估篇 |
| **401** | Android 爛裝置想跑人臉辨識0 – 到底有多爛？ | `qm215`, `arm-cortex-a53`, `hardware-bottleneck`, `edge-ai` | **PID 1101** (《爛裝置想跑 AI》全系列架構導...)<br/>**PID 461** (Android 爛裝置想跑人臉辨...) | 硬體規格解構（4x A53 1.3GHz / 2GB RAM），直接銜接系統評估 |
| **461** | Android 爛裝置想跑人臉辨識1 – 評估第一 | `memory-profiling`, `smaps`, `hardware-benchmark`, `bom-cost` | **PID 401** (Android 爛裝置想跑人臉辨...)<br/>**PID 416** (Android 爛裝置想跑人臉辨...) | 以 dumpsys meminfo 與 smaps 建立記憶體基準線，引出後續裁剪需求 |
| **416** | Android 爛裝置想跑人臉辨識2 – 記憶體優化：無用系統服務徹底剔除 | `system-slimming`, `init-rc`, `aosp-services`, `memory-optimization` | **PID 461** (Android 爛裝置想跑人臉辨...)<br/>**PID 418** (Android 爛裝置想跑人臉辨...) | 裁剪 28 個原生系統服務奪回 350MB，為內核記憶體擴展騰出空間 |
| **418** | Android 爛裝置想跑人臉辨識3 – 系統優化：ZRAM, SWAP, KSM 擴張最大值 | `zram-swap`, `linux-kernel-tuning`, `ksm`, `memory-compression` | **PID 416** (Android 爛裝置想跑人臉辨...)<br/>**PID 431** (Android 爛裝置想跑人臉辨...) | LZ4 虛擬記憶體擴展，與 Userspace LMKD 共同構成雙層記憶體控場閥門 |
| **431** | Android 爛裝置想跑人臉辨識4 – 記憶體控場師LMKD | `lmkd`, `pressure-stall-info`, `oom-killer`, `process-supervision` | **PID 418** (Android 爛裝置想跑人臉辨...)<br/>**PID 453** (Android 爛裝置想跑人臉辨...) | Linux PSI 微秒級壓力感測與進程守護，接軌 Dalvik/ART GC 節流 |
| **453** | Android 爛裝置想跑人臉辨識5 – GC 是唯一會關心你 OOM 的好人 | `garbage-collection`, `art-runtime`, `allocation-rate`, `zero-allocation` | **PID 431** (Android 爛裝置想跑人臉辨...)<br/>**PID 912** (Android 爛裝置想跑人臉辨...)<br/>**PID 933** (Android 爛裝置想跑人臉辨...) | 解析 ART GC 觸發機制，提出 0-new 鐵律，直接支撐相機零拷貝管線 |
| **912** | Android 爛裝置想跑人臉辨識6 – 三路高頻影像流：三倍蓋亞，趕快 GC | `zero-copy`, `direct-buffer`, `camera-pipeline`, `bitmap-pool` | **PID 453** (Android 爛裝置想跑人臉辨...)<br/>**PID 952** (Android 爛裝置想跑人臉辨...)<br/>**PID 968** (Android 爛裝置想跑人臉辨...) | 單一可重用 Bitmap 鐵碗與 DirectByteBuffer，為後續 FastCV 影像轉換提供指標 |
| **933** | Android 爛裝置想跑人臉辨識 – GC Thrashing 思路補充 | `gc-thrashing`, `finalizer-reference`, `thread-scheduling`, `memory-leak` | **PID 453** (Android 爛裝置想跑人臉辨...)<br/>**PID 912** (Android 爛裝置想跑人臉辨...) | 深入 FinalizerReference 堆疊鎖死引起的 GC Thrashing 崩潰排查 |
| **895** | Android 爛裝置想跑人臉辨識7 – 物理世界需要 watchdog | `watchdog`, `hardware-reliability`, `process-supervision`, `high-availability` | **PID 431** (Android 爛裝置想跑人臉辨...)<br/>**PID 1010** (Android 爛裝置想跑人臉辨...) | 軟硬體雙看門狗保活機制，為 7x24 工控閘機與斷網同步提供底層可用性保障 |
| **952** | Android 爛裝置想跑人臉辨識8 – YUV_420_888 還能怎樣加速：QFastCV | `qualcomm-fastcv`, `yuv-conversion`, `jni-zero-copy`, `simd-acceleration` | **PID 912** (Android 爛裝置想跑人臉辨...)<br/>**PID 1006** (Android 爛裝置想跑人臉辨...) | JNI 零拷貝指標直穿 FastCV 函式庫，引申出 NEON 極限榨汁需求 |
| **1006** | Android 爛裝置想跑人臉辨識 番外篇 – 從 50ms 到 3ms：ARM NEON、FastCV 與記憶體極限榨汁指南 | `simd-neon`, `cache-blocking`, `latency-hiding`, `assembly-optimization` | **PID 952** (Android 爛裝置想跑人臉辨...)<br/>**PID 943** (Android 爛裝置想跑人臉辨...) | A53 延遲隱藏與 L1 快取分塊，為 1:N 特徵矩陣相乘打下底層向量化基石 |
| **943** | Android 爛裝置想跑人臉辨識9 – 兄弟齊心，軟硬兼施：ARM Compute Library (ACL) | `arm-compute-library`, `sgemm`, `matrix-multiplication`, `simd-neon` | **PID 1006** (Android 爛裝置想跑人臉辨...)<br/>**PID 968** (Android 爛裝置想跑人臉辨...) | ARM Compute Library ACL SGEMM 實測，完成 AI 特徵向量極限比對 |
| **968** | Android 爛裝置想跑人臉辨識10 – 雙鏡頭的時空修羅場：RGB 與 ToF | `dual-camera-sync`, `sensor-fusion`, `timestamp-alignment`, `time-of-flight` | **PID 912** (Android 爛裝置想跑人臉辨...)<br/>**PID 997** (Android 爛裝置想跑人臉辨...) | RGB 與 ToF 雙鏡頭時間戳滑動視窗校驗，為 3D 點雲輸入提供對齊影格 |
| **997** | Android 爛裝置想跑人臉辨識11 – ToF RAW12 轉 3D 點雲 | `time-of-flight`, `raw12-unpacking`, `simd-neon`, `point-cloud` | **PID 968** (Android 爛裝置想跑人臉辨...)<br/>**PID 1006** (Android 爛裝置想跑人臉辨...) | RAW12 拆包與 NEON 牛頓疊代開方，產出活體檢測所需之 3D 空間點雲 |
| **1010** | Android 爛裝置想跑人臉辨識12 – 說到底還是一台 IOT：WebSocket 篇 | `websocket-iot`, `offline-sync`, `sqlite-optimization`, `cursorwindow-limit` | **PID 895** (Android 爛裝置想跑人臉辨...)<br/>**PID 1118** (Android 爛裝置想跑人臉辨...) | 閘機 WebSocket 離線補傳、CursorWindow 2MB 邊界防禦與磁碟照片路徑化 |
| **1015** | Android 爛裝置想跑人臉辨識13 – 為了幾乎不會用到的功能需要大改特改的 WebRTC | `webrtc-stream`, `frame-dispatcher`, `camera-hal3`, `nat-traversal` | **PID 912** (Android 爛裝置想跑人臉辨...)<br/>**PID 30** (Android Camera a...) | 單進程相機多路影格分發至 WebRTC VideoCapturer，連結 Camera HAL3 架構 |
| **1118** | Android 爛裝置想跑人臉辨識14 – 門禁機當 BLE Peripheral 的現場踩坑記 | `ble-peripheral`, `gatt-server`, `packet-fragmentation`, `iot-provisioning` | **PID 1010** (Android 爛裝置想跑人臉辨...) | 31-Byte 廣播預算裁剪、GATT 特徵值分包序號與原子化 Transaction Commit |

### 專題：Jetpack Compose 渲染機制深水區 (4 篇) (`series-compose-internals`)

| PID | 文章標題 | 專屬技術標籤 | 技術關聯文章 (Related PIDs) | 關聯因果鏈說明 (Relation Reason) |
| :-: | :--- | :--- | :--- | :--- |
| **650** | Compose 三階段渲染管線 | `compose-pipeline`, `single-pass-layout`, `measure-and-layout`, `draw-phase` | **PID 713** (Jetpack Compose:...)<br/>**PID 653** (Modifier 效能 Draw...) | 定義 Composition/Layout/Draw 三階段與單趟測量原則，為狀態調優與自訂繪圖奠基 |
| **713** | Jetpack Compose: 何時該用 derivedStateOf？ | `derived-state`, `state-management`, `recomposition-optimization`, `snapshot-state` | **PID 650** (Compose 三階段渲染管線...)<br/>**PID 820** (@Immutable @Stab...) | 利用 derivedStateOf 進行高頻 State 降頻，防範非必要重組擴散 |
| **820** | @Immutable @Stable 如果 immutableList 內包含 list ．這樣會造成 recompstion 嗎？ | `immutable-stable`, `recomposition-optimization`, `compose-compiler`, `data-class` | **PID 713** (Jetpack Compose:...)<br/>**PID 650** (Compose 三階段渲染管線...) | 剖析集合型別在 Compose Compiler 眼中的不穩定性，以相等性比對防禦重組 |
| **653** | Modifier 效能 Draw 啥比較好：drawBehind , drawWithContent,drawWithCache | `drawwithcache`, `compose-drawing`, `graphics-performance`, `render-optimization` | **PID 650** (Compose 三階段渲染管線...) | 實測 drawBehind / drawWithContent / drawWithCache，快取高建構成本繪圖物件 |

### 專題：Kotlin 語言底層與非同步併發 (7 篇) (`series-kotlin-under-the-hood`)

| PID | 文章標題 | 專屬技術標籤 | 技術關聯文章 (Related PIDs) | 關聯因果鏈說明 (Relation Reason) |
| :-: | :--- | :--- | :--- | :--- |
| **667** | Thread 和 Coroutine 的理解 | `kotlin-coroutines`, `context-switch`, `jvm-threading`, `concurrency-primitives` | **PID 649** (Kotlin 如何預防 Laun...)<br/>**PID 634** (viewModelScope v...) | 對比 OS 核心模式切換與 JVM 協程非阻塞調度，開啟非同步治理脈絡 |
| **649** | Kotlin 如何預防 Launch 連發，搜尋任務 | `debounce`, `flow-concurrency`, `coroutine-cancellation`, `race-condition` | **PID 667** (Thread 和 Corouti...)<br/>**PID 634** (viewModelScope v...) | UI 物理防抖與 Flow debounce / cancel 競態防禦實戰 |
| **655** | inline, noinline, crossinline：存在即合理 | `inline-functions`, `bytecode-optimization`, `higher-order-functions`, `lambda-allocation` | **PID 778** (lateinit vs lazy...)<br/>**PID 639** (kotlin init 前初始化...) | 剖析高階函式 Function 物件堆疊分配與 inline 字節碼平鋪邊界 |
| **778** | lateinit vs lazy | `lateinit-lazy`, `delegated-properties`, `thread-safety`, `property-initialization` | **PID 765** (Difference betwe...)<br/>**PID 639** (kotlin init 前初始化...) | 比較 var 延遲承諾與 val 雙重檢查鎖定 (DCL) 執行緒安全代理屬性 |
| **765** | Difference between constructors and init in kotlin | `kotlin-constructors`, `init-execution-order`, `class-initialization`, `kotlin-oop` | **PID 778** (lateinit vs lazy...)<br/>**PID 639** (kotlin init 前初始化...) | 梳理 Primary / Secondary 建構子與 init 宣告順序之交替執行機制 |
| **639** | kotlin init 前初始化屬性會發生啥事 | `init-trap`, `coroutine-dispatch`, `main-looper-queue`, `initialization-race` | **PID 765** (Difference betwe...)<br/>**PID 634** (viewModelScope v...) | 揭露 viewModelScope.launch 在 Looper 事件隊列中引發的屬性未初始化競態 |
| **632** | id(“org.kotlin.xxxx”) version “2.1.0” apply false  這不要你還特地寫上去啊？. | `gradle-kotlin-dsl`, `plugin-management`, `build-system`, `dependency-resolution` | **PID 802** (Hilt 指南 組內分享...) | Kotlin 2.0+ 集中化外掛管理，為多模組與依賴注入編譯期提供基礎設施 |

### 專題：現代 Android 架構設計與邊界治理 (7 篇) (`series-modern-architecture`)

| PID | 文章標題 | 專屬技術標籤 | 技術關聯文章 (Related PIDs) | 關聯因果鏈說明 (Relation Reason) |
| :-: | :--- | :--- | :--- | :--- |
| **634** | viewModelScope vs rememberCoroutineScope 其實沒啥好 versus ，就是 SOC 職責分離 | `coroutine-scope`, `viewmodel-scope`, `separation-of-concerns`, `lifecycle-aware` | **PID 672** (SupervisorJob 不就...)<br/>**PID 783** (handle all repos...) | 釐清 UI 存活期與 ViewModel 存活期之 SOC 職責分離 |
| **672** | SupervisorJob 不就是 viewModelScope嗎？ | `supervisor-job`, `exception-handling`, `structured-concurrency`, `coroutine-cancellation` | **PID 634** (viewModelScope v...)<br/>**PID 783** (handle all repos...) | 剖析結構化併發中的子協程失敗隔離與 CancellationException 傳播 |
| **802** | Hilt 指南 組內分享 | `hilt-di`, `dependency-injection`, `modular-architecture`, `dagger-code-gen` | **PID 636** (麻煩 ViewModelProv...)<br/>**PID 641** (CreationExtras.i...) | Dagger 編譯期 Aggregating Processor 生成與多模組依賴注入邊界 |
| **636** | 麻煩 ViewModelProvider.Factory 你了，因為系統不讓我直接 new 一個 ViewModel | `viewmodel-factory`, `viewmodel-lifecycle`, `factory-pattern`, `jetpack-viewmodel` | **PID 624** (fun GameScreen(g...)<br/>**PID 641** (CreationExtras.i...) | 解析系統底層反射實例化 ViewModel 的必要條件與 Factory 封裝職責 |
| **624** | fun GameScreen(gameViewModel: GameViewModel = GameViewModel()) 這樣寫有啥問題？ | `composable-anti-patterns`, `dependency-inversion`, `viewmodel-injection`, `preview-testing` | **PID 636** (麻煩 ViewModelProv...)<br/>**PID 634** (viewModelScope v...) | 批判 Composable 預設參數 new ViewModel 破壞 Hoisting 與 Preview 的架構反模式 |
| **783** | handle all repostiory operation  that out of Composable/ViewModel scope | `clean-architecture`, `repository-pattern`, `application-scope`, `offline-operations` | **PID 634** (viewModelScope v...)<br/>**PID 672** (SupervisorJob 不就...)<br/>**PID 1010** (Android 爛裝置想跑人臉辨...) | 設計超越 ViewModel 生命週期的 Repository 獨立長任務 CoroutineScope 邊界 |
| **641** | CreationExtras.inventoryApplication() 這有點跳 | `creation-extras`, `jetpack-lifecycle`, `viewmodel-instantiation`, `decoupling` | **PID 636** (麻煩 ViewModelProv...)<br/>**PID 802** (Hilt 指南 組內分享...) | 利用 CreationExtras 鍵值字典解耦 AndroidViewModel(application) 歷史包袱 |

### 專題：Android 相機架構演進三部曲 (3 篇) (`series-camera-hal3`)

| PID | 文章標題 | 專屬技術標籤 | 技術關聯文章 (Related PIDs) | 關聯因果鏈說明 (Relation Reason) |
| :-: | :--- | :--- | :--- | :--- |
| **20** | Android Camera analyze (一) – Camera 1 Architecture | `camera1-legacy`, `camera-service`, `client-server-ipc`, `aosp-multimedia` | **PID 27** (Android Camera a...) | 剖析 Camera1 時代的 C/S 架構與 JNI 回調拷貝開銷 |
| **27** | Android Camera analyze (二) – Camera 2 Introduction. | `camera2-hal3`, `pipeline-model`, `asynchronous-capture`, `capturerequest` | **PID 20** (Android Camera a...)<br/>**PID 30** (Android Camera a...) | 現代 HAL3 管道化模型、CaptureRequest / CaptureResult 單向非同步佇列 |
| **30** | Android Camera analyze (三) – How to create Camera 2. | `camera2-session`, `surface-target`, `camera-device-callback`, `camera-pipeline` | **PID 27** (Android Camera a...)<br/>**PID 912** (Android 爛裝置想跑人臉辨...)<br/>**PID 1015** (Android 爛裝置想跑人臉辨...) | 實作 CameraDevice、CaptureSession 與多重 Surface 輸出管線閉環 |

### 專題：AOSP 原生 FMRadio 系統服務拆解 (5 篇) (`series-fmradio-aosp`)

| PID | 文章標題 | 專屬技術標籤 | 技術關聯文章 (Related PIDs) | 關聯因果鏈說明 (Relation Reason) |
| :-: | :--- | :--- | :--- | :--- |
| **8** | FMRadio 開發筆記 （一）-概論 | `aosp-framework`, `fmradio-architecture`, `hardware-hal`, `system-service` | **PID 5** (Analyzing UI Per...) | FMRadio 系統架構全貌，解析應用層到晶片 HAL 的通訊流程 |
| **5** | FMRadio 開發筆記 （二）- FMRadioMain | `service-connection`, `ipc-binder`, `activity-lifecycle`, `service-binding` | **PID 8** (Android 爛裝置想跑人臉辨...)<br/>**PID 13** (FMRadio 開發筆記 （三）...) | Activity 綁定 Service、ServiceConnection 異步回調與跨進程 IPC |
| **13** | FMRadio 開發筆記 （三）- FMRadioService | `background-service`, `hardware-control`, `ipc-binder`, `state-machine` | **PID 5** (Analyzing UI Per...)<br/>**PID 14** (FMRadio 開發筆記 （四）...) | 背景 Service 常駐守護、底層硬體指令轉發與廣播狀態同步 |
| **14** | FMRadio 開發筆記 （四）- AlterActivity | `audio-focus`, `audiomanager`, `interruption-handling`, `media-playback` | **PID 13** (FMRadio 開發筆記 （三）...)<br/>**PID 17** (FMRadio 開發筆記 （五）...) | AudioManager 音訊焦點搶佔協同與來電/通訊中斷之瞬時降音復原 |
| **17** | FMRadio 開發筆記 （五）- Other | `broadcast-receiver`, `hardware-peripheral`, `headset-detection`, `system-broadcast` | **PID 13** (FMRadio 開發筆記 （三）...) | ACTION_HEADSET_PLUG 廣播監聽、耳機天線硬體依賴防禦與邊界處理 |

### 專題：獨立產品 Funny Vote 架構演進史 (3 篇) (`series-funny-vote`)

| PID | 文章標題 | 專屬技術標籤 | 技術關聯文章 (Related PIDs) | 關聯因果鏈說明 (Relation Reason) |
| :-: | :--- | :--- | :--- | :--- |
| **289** | Funny Vote 開發雜記 | `product-bootstrapping`, `prototype-design`, `side-project`, `google-play-policy` | **PID 320** (Funny vote APP -...) | 從零單幹 Side Project、原型驗證與 Google Play 假冒政策上訴全紀錄 |
| **320** | Funny vote APP -MVP 更新雜記 | `mvp-pattern`, `architectural-refactoring`, `legacy-migration`, `code-decoupling` | **PID 289** (Funny Vote 開發雜記...)<br/>**PID 334** (Funny vote APP -...) | 將龐大上帝 Activity 拆解為 MVP 職責分離架構之重構演進 |
| **334** | Funny vote APP -MVP Kotlin 改版雜記 | `kotlin-migration`, `language-interop`, `codebase-modernization`, `refactoring` | **PID 320** (Funny vote APP -...)<br/>**PID 667** (Thread 和 Corouti...) | Java 既有程式碼漸進式遷移 Kotlin、空安全適配與語法互操作 |

### 專題：早期 Android SQLite ORM 實戰演進 (3 篇) (`series-legacy-orm`)

| PID | 文章標題 | 專屬技術標籤 | 技術關聯文章 (Related PIDs) | 關聯因果鏈說明 (Relation Reason) |
| :-: | :--- | :--- | :--- | :--- |
| **226** | GreenDao 3 Introduction | `greendao-3`, `sqlite-orm`, `code-generation`, `database-crud` | **PID 85** (Android ORM Libr...) | GreenDAO 3 註解與代碼生成引擎機制解析 |
| **85** | Android ORM Library- Green DAO（一） introduction | `greendao-legacy`, `orm-benchmark`, `sqlite-performance`, `legacy-architecture` | **PID 226** (GreenDao 3 Intro...)<br/>**PID 92** (Android ORM Libr...) | 早期 SQLite ORM 效能對比評測 (GreenDAO vs ORMLite) |
| **92** | Android ORM Library – Green DAO（二）Question: Why can’t set default value for entities | `sqlite-default-value`, `orm-gotchas`, `schema-migration`, `primitive-wrappers` | **PID 85** (Android ORM Libr...)<br/>**PID 1010** (Android 爛裝置想跑人臉辨...) | 排查 Primitive 型別未觸發 SQLite DEFAULT 約束的暗坑，連結 SQLite 儲存實戰 |

### 專題：代碼整潔與軟體工匠研讀筆記 (3 篇) (`series-clean-code`)

| PID | 文章標題 | 專屬技術標籤 | 技術關聯文章 (Related PIDs) | 關聯因果鏈說明 (Relation Reason) |
| :-: | :--- | :--- | :--- | :--- |
| **98** | Clean code: 無瑕的程式碼 – 書摘心得（一） | `clean-code`, `naming-conventions`, `single-responsibility`, `refactoring-principles` | **PID 101** (Android 爛裝置想跑人臉辨...) | 變數/函式命名之道、單一職責原則與程式碼壞味道消除 |
| **101** | Clean code: 無瑕的程式碼 – 書摘心得（二） | `error-handling`, `unit-testing`, `clean-architecture`, `software-craftsmanship` | **PID 98** (Clean code: 無瑕的程...)<br/>**PID 140** (The Clean coder:...) | 錯誤處理與邊界隔離、單元測試 FIRST 原則之工匠實踐 |
| **140** | The Clean coder: 無瑕的程式碼 番外篇 – 書摘心得 | `professionalism`, `software-craftsmanship`, `effort-estimation`, `career-growth` | **PID 98** (Clean code: 無瑕的程...)<br/>**PID 101** (Android 爛裝置想跑人臉辨...) | 專業軟體工匠承諾、時程估算圓錐與溝通邊界修養 |

