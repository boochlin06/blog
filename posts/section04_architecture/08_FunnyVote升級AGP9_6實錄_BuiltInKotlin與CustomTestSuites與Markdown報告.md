# 拿 FunnyVote 實升 AGP 9.6.0-rc01：Built-in Kotlin、Custom Test Suites 跟寫給 AI Agent 讀的 report.md

> 原文網址：https://boochlin.com/?p=1757
> 發布日期：2026-12-28
> 文章編號：1757

![AGP 9.6 — BUILT FOR AGENTS?](../../assets/images/agp96_build_authoring_cover.webp)

上一篇在 `FunnyVote` 幫小 app 加 `:baselineprofile` 的時候，順手撞到一個蠻煩的雷。

當時的 `AGP 8.7.3` 配 Kotlin `2.2.0`，跑 `:app:assembleRelease` 的 `lintVitalAnalyzeRelease` 直接噴錯炸掉，最後只能暫時掛 `-x lintVitalRelease -x lintVitalAnalyzeRelease` 繞過去。

反正這條是教學分支，乾脆另外切一條 `agp-9-6-modernization` branch（不動原本的 `koin-kotzilla-testing`），直接跳上 `AGP 9.6.0-rc01` 配 Built-in Kotlin `2.5.0`、KSP `2.3.16`、Room `2.8.5`、Robolectric `4.18.1` 跟 `androidx.baselineprofile` `1.5.0`，順便把 AGP 9.6 新塞進來的 build 設定跟測試報表功能一次試完。

先講結果：全部跑過了。

![AGP 9.6.x Build & Test Authoring Architecture](../../assets/images/agp96_build_authoring_diagram.webp)

## 把 SDK 跟 Built-in Kotlin 收進 settings.gradle.kts，順便踩出三個遷移坑

AGP 9.6 可以直接在 `settings.gradle.kts` 掛 `com.android.settings`，把原本分散在各模組的 `compileSdk`、`minSdk`、`targetSdk` 跟 Built-in Kotlin 版本集中管起來：

```kotlin
// settings.gradle.kts
plugins {
    id("com.android.settings") version "9.6.0-rc01"
}

android {
    kotlinGradlePluginVersion = "2.5.0"
    compileSdk {
        version = release(35)
    }
    minSdk { version = release(24) }
    targetSdk { version = release(35) }
}
```

設定完之後，`:app` 跟 `:baselineprofile` 裡的 `org.jetbrains.kotlin.android` 就能整個拔掉，也不用重複寫 `compileSdk` 跟 `targetSdk`（只有 `:baselineprofile` 另外覆寫 `minSdk = 28`）。

不過實際跑起來連撞三個很真實的遷移坑，比讀 release notes 有感多了。

第一個是 Gradle 版本。`9.6.0-rc01` 並不是配 Gradle `9.6.0`，我一開始傻傻升到 `9.6.0`，結果一跑就被 `com.android.internal.version-check` 擋下來，明講最低要 `9.9.3`。(好在下載只要幾秒，換掉 wrapper 就過)

第二個是 `customSuites` 的相依寫法。我在 `hostJar.dependencies` 裡面照舊寫 `implementation(platform("io.insert-koin:koin-bom:4.1.1"))`，編譯直接炸 `Unresolved reference 'platform'`，改直接寫版本號 `io.insert-koin:koin-test:4.1.1` 跟 `koin-android-test:4.1.1` 才解決。

第三個在 `:baselineprofile` 模組。AGP 9 新 DSL 把 `testOptions.managedDevices.devices` 拿掉了，得改成 `testOptions.managedDevices.localDevices`。

另外也提醒一個版本管理的現實問題。`settings.gradle.kts` 裡的 `plugins {}` 跟 `kotlinGradlePluginVersion` 吃不到 `libs.versions.toml`，等於 AGP 跟 Kotlin 版本會多複製一份在檔案外面；如果團隊有用 Renovate，記得把 `com.android.settings` 放進同一組 group，再補一段 regex `customManagers` 去盯 `kotlinGradlePluginVersion`，不然久了兩邊一定漂移。

這輪升完最意外的收穫反而是 `:app:assembleRelease`。

我這次完全沒加 `-x lintVitalRelease`，`lintVitalAnalyzeRelease`、`lintVitalRelease` 跟 R8 全部 53 秒一次綠燈，連以前洗版的 Kotlin metadata warning 都不見了；更誇張的是 APK 體積直接從 `2,513,768` B 掉到 `2,007,259` B（少了 `506,509` B，約 **-20.1%**），class 總數從 `4,769` 掉到 `3,511`，壓縮後 DEX 總計從 `1,881,111` B 壓到 `1,645,580` B，`.prof` 也從 `9,232` B 縮到 `8,032` B。(當然這是 AGP 9.6、新版 R8、Kotlin 2.5、Room 2.8.5 跟 KSP 2.3.16 一起升級的綜合效果，沒辦法單獨歸功給哪一個開關)

Kotlin `2.5.0` 編譯期還順手幫我多抓到一條新 warning：`AboutAppScreen.kt:141` 裡有個 `runCatching` 回傳值完全沒接被丟掉，以前都沒叫過。

## Custom Test Suites：終於不用把所有測試全塞進 src/test/

過去寫 Android 十幾年，測試位置基本只有二分法：JVM 單元測試塞 `src/test/`，要模擬器的塞 `src/androidTest/`。

以前在 `FunnyVote` 弄的四層 Koin 測試金字塔，其實全部硬塞在 `src/test/` 裡面，JUnit 4 跟 Robolectric 混在一鍋跑。

AGP 9.6 把 `android.testOptions.customSuites` 開放出來之後（目前要開 `android.experimental.testSuiteSupport=true`），總算能自己切出獨立的測試套組，而且直接跑 JUnit 5 engine：

```kotlin
// app/build.gradle.kts（位於 android.testOptions 底下）
customSuites {
    create("koinGraphSuite") {
        targetVariants += "debug"
        hostJar {
            enableAndroidResources = true
            dependencies {
                implementation("org.junit.jupiter:junit-jupiter-api:5.14.5")
                implementation("io.insert-koin:koin-test:4.1.1")
                implementation("io.insert-koin:koin-android-test:4.1.1")
            }
        }
        useJunitEngine {
            includeEngines += "junit-jupiter"
            enginesDependencies.add("org.junit.jupiter:junit-jupiter-engine:5.14.5")
            enginesDependencies.add("org.junit.platform:junit-platform-launcher:1.14.5")
        }
        targets {
            create("default")
        }
    }
}
```

我在 `app/src/koinGraphSuite/kotlin/` 新增了一支 `KoinGraphArchitectureSuiteTest.kt`，專門放 JUnit 5 的架構護欄測試（驗證 `appModule.androidVerify(...)`、qualifier 不撞名、還有 `NgramUtil.generateBiGrams()` 的 60 字截斷保護）。

跑完 `testDebugUnitTest`（57 條 JUnit 4 全過）加上 `testDebugKoinGraphSuiteDefaultTestSuite`（3 條 JUnit 5 全過），兩邊各走各的 engine 互不干擾。

順便記個實測細節：搭 `android.experimental.reportAggregationSupport=true` 跑 `:app:testAllSuites` 的時候，它會把 `connectedDebugAndroidTest` 也一併拉進來跑，我這台沒插實機就直接卡在 `No connected devices!`；CI 上如果沒掛模擬器，記得改挑具體 task 或先配好 GMD。

## enableMarkdownReport=true：這功能根本是寫給 AI Agent 省 token 用的

這次讓我最買單的反而是 `gradle.properties` 裡這行小開關：

```properties
android.experimental.testSuiteSupport=true
android.experimental.testOptions.enableMarkdownReport=true
android.experimental.reportAggregationSupport=true
```

打開之後，每次跑完測試，AGP 會在原本的 JUnit XML 跟 HTML 旁邊多吐一份 `report.md`。直接看一下 `testDebugUnitTest` 吐出來的原檔：

```markdown
---
project: ":app"
total: 57
passed: 57
failed: 0
skipped: 0
---

# Test report: :app

## Summary

| Module | Suite | Variant | Total | Passed | Failed | Skipped |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: |
| :app | UnitTest | debug | 57 | 57 | 0 | 0 |
```

前面甚至直接帶了 YAML frontmatter。

拿這次 `FunnyVote` 實跑出來的檔案大小比一比就超有感：

| 測試套組 | 結果 | JUnit XML | HTML 報告 | `report.md` | 體積縮減 |
|---|---|---|---|---|---|
| `testDebugUnitTest`（JUnit 4） | `57 / 57` | `11` 檔、`22,745` B | `21` 檔、`92,316` B | **`262` B**（15 行） | 比 XML 省 **98.8%**（86.8×）／比 HTML 省 **99.7%**（352×） |
| `koinGraphSuite`（JUnit 5） | `3 / 3` | `1` 檔、`8,254` B | `3` 檔、`46,155` B | **`264` B**（15 行） | 比 XML 省 **96.8%**（31.3×）／比 HTML 省 **99.4%**（175×） |

以前終端機跑測試或丟給 AI coding agent 修 bug，動不動就要啃幾十 KB 的 XML 標籤跟 HTML 樣板，現在讀 `262` B 就知道哪條掛掉、哪邊要修。

這根本不是寫給瀏覽器看的，就是給終端機派跟 AI Agent 省 token 用的。(不用再假裝不是了)

當然也要潑點冷水。`9.6.0-rc01` 畢竟還是 RC，而且 `testSuiteSupport`、`enableMarkdownReport` 跟 `reportAggregationSupport` 三個開關都還躺在 `android.experimental.*` 底下，未來 DSL 隨時有可能微調。

公司主力專案不用急著今天升，先切一條 branch 驗證相容性、等 GA 穩了再進主線比較安心；個人 side project 或實驗分支現在就可以切過來爽用，光不用再忍 `lintVitalAnalyzeRelease` 炸 metadata 就很值了。

這次整包改動都已經推上 `FunnyVote` 的 `agp-9-6-modernization` branch（commit `5b87c0c`）。

## 參考資料

- [Build authoring improvements in AGP 9.6.x (Harsh Shandilya / msfjarvis.dev)](https://msfjarvis.dev/posts/build-authoring-improvements-in-agp-96x/)
- [Android Gradle plugin 9.6 preview release notes (Android Developers)](https://developer.android.com/build/releases/agp-preview)
- [FunnyVote (agp-9-6-modernization branch, commit 5b87c0c)](https://github.com/boochlin06/FunnyVote/tree/agp-9-6-modernization)
- [小 App 做 Baseline Profile 其實沒快 30%：拿 FunnyVote 實拆 APK 看 DEX 重排跟 .dm 真相](https://boochlin.com/?p=1754)
