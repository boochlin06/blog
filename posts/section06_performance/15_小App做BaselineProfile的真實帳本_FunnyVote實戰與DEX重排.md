# 小 App 做 Baseline Profile 其實沒快 30%：拿 FunnyVote 實拆 APK 看 DEX 重排跟 .dm 真相

> 原文網址：https://boochlin.com/?p=1754
> 發布日期：2026-12-27
> 文章編號：1754

![10% FASTER — STILL WORTH IT?](../../assets/images/small_app_baseline_profile_cover.webp)

講到 Baseline Profile，官方跟大廠案例最常喊的數字就是冷啟動快 30% 到 35%。

之前整理 Grab 一千萬行專案（`#1720`）時，他們光靠補 Baseline Profiles 配 R8 瘦身就砍掉 27% 冷啟動。

問題是小 app 照做根本不會有這種數字。

規模小的 Compose 專案通常只會多快 10% 上下，換成實測毫秒大概就 27 ms 左右，肉眼幾乎無感。(除非你手上拿的是五年前的低階入門機)

那小團隊還值不值得花半天把 `:baselineprofile` 接起來？

我自己不想只看別人的數字瞎猜，乾脆直接拿 `FunnyVote` 的 `koin-kotzilla-testing` branch 動手裝起來，把改動前後的 Release APK 整個拆開來算一次帳。

![Baseline Profile vs Startup Profile DEX Layout and Sideload .dm Pipeline](../../assets/images/small_app_baseline_profile_diagram.webp)

## 為什麼小 Compose App 只多快 ~10%，還很容易量出假數據

動手改任何 Gradle 檔之前，我先編了一版乾淨的 `FunnyVote` Release APK 來拆。

結果不拆不知道，連 `:baselineprofile` 模組都還沒建，APK 裡面就已經躺著 `assets/dexopt/baseline.prof` 了。

容量 `5,569` bytes，旁邊還帶一個 `674` bytes 的 `baseline.profm`。

翻 `mergeReleaseArtProfile/baseline-prof.txt` 更直接，裡面早就有 `4,022` 行規則：光 `Landroidx/compose/` 就佔了 `1,324` 行，`Lkotlinx/coroutines/` 也有 `580` 行，自家 `Lcom/heaton/funnyvote/` 是 `0` 行；至於 `startup-prof.txt` 則是完全沒有。

現在主流 Android 套件早就把 library 級的 Baseline Profile 塞進 AAR 裡自動合併了。就算你什麼都沒寫，Compose 的熱路徑也已經預編譯了一大半。

所以跑 Macrobenchmark 的時候蠻容易踩到一個比對盲點。

拿 `CompilationMode.None()`（完全不做 AOT）直接跟全開 profile 比，跑出來的漂亮百分比，其實有一大半是把 Google 跟 JetBrains 已經送你的功勞算在自己頭上。

想看自家 profile 到底多擠出多少，要另外留一版「只有 library profile」的基準 APK 做三方對照，數字才算實打實。

小 app 只剩最後 10% 左右還值得做，主要就是 Google Play Cloud Profiles 吃安裝量，大廠上版幾小時就能蒐集夠多使用軌跡生出雲端 profile；小 app 或常上版的 side project，往往還沒湊滿樣本就又換下一版了。自己打包 Baseline Profile，至少保證低階機用戶安裝第一天不用吃純 JIT 解譯冷啟動。

CP 值還是有。

## 實際幫 FunnyVote 加上 :baselineprofile：別把整條流程都塞進 Startup Profile

這次直接搭 AGP `8.7.3` + `androidx.baselineprofile` `1.3.4` + `androidx.profileinstaller` `1.4.1`，並打開 `dexLayoutOptimization = true`。

```kotlin
// app/build.gradle.kts（只列新增關鍵區塊）
plugins {
    id("androidx.baselineprofile")
}

baselineProfile {
    dexLayoutOptimization = true
    automaticGenerationDuringBuild = false
    saveInSrc = true
}

dependencies {
    implementation("androidx.profileinstaller:profileinstaller:1.4.1")
    "baselineProfile"(project(":baselineprofile"))
}
```

寫 `BaselineProfileGenerator.kt` 時，我把啟動跟互動拆成兩支 test。

一支設 `includeInStartupProfile = true`，只跑冷啟動到首頁投票列表繪出，不要手癢把整個設定頁或冷門對話框也塞進去；另一支設 `false`，再補切 tab 跟進投票詳情頁的互動路徑。

```kotlin
@RunWith(AndroidJUnit4::class)
@LargeTest
class BaselineProfileGenerator {

    @get:Rule
    val rule = BaselineProfileRule()

    @Test
    fun generateStartupProfile() {
        rule.collect(
            packageName = "com.heaton.funnyvote",
            includeInStartupProfile = true,
        ) {
            pressHome()
            startActivityAndWait()
            device.wait(Until.hasObject(By.textContains("Android 開發最推薦")), 10_000L)
            device.waitForIdle()
        }
    }

    @Test
    fun generateJourneyBaselineProfile() {
        rule.collect(
            packageName = "com.heaton.funnyvote",
            includeInStartupProfile = false,
        ) {
            pressHome()
            startActivityAndWait()
            device.wait(Until.hasObject(By.textContains("Android 開發最推薦")), 10_000L)

            device.findObject(By.text("最新上架"))?.click()
            device.wait(Until.hasObject(By.textContains("Kotlin")), 10_000L)

            device.findObject(By.text("熱門排行"))?.click()
            device.wait(Until.hasObject(By.textContains("Android 開發最推薦")), 10_000L)

            device.findObject(By.textContains("Android 開發最推薦"))?.click()
            device.wait(Until.hasObject(By.textContains("MVI + Jetpack Compose")), 10_000L)
            device.pressBack()
            device.waitForIdle()
        }
    }
}
```

API 33 以後的模擬器跑 `BaselineProfileRule` 已經不需要 root，所以我直接用本機現有的 API 35 ARM64 `google_apis_playstore` 映像檔建一顆 GMD（`pixel6Api35`），跑 `:app:generateReleaseBaselineProfile` 花了 5 分 48 秒一次產出成功。

順帶記一個小插曲。AGP `8.7.3` 的 `lintVitalAnalyzeRelease` 碰到 Kotlin `2.2.0` metadata 會直接炸掉，所以我這輪本機建置是先帶 `-x lintVitalRelease -x lintVitalAnalyzeRelease` 繞過去的。(正式 CI 還是建議把 AGP 一起升齊)

來看改動前後拆 `app-release.apk` 的真實數字：

| 指標 | 改動前（僅 library profile） | 改動後（`:baselineprofile` + Startup Profile） | 變化 |
|---|---|---|---|
| APK 大小 | `2,370,350` B | `2,513,768` B | `+143,418` B（含 debug 簽章塊與 2-DEX 開銷） |
| `assets/dexopt/baseline.prof` | `5,569` B | `9,232` B | `+3,663` B（`+65.8%`） |
| `assets/dexopt/baseline.profm` | `674` B | `488` B | `-186` B |
| 合併 `baseline-prof.txt`（非空行） | `4,022` 行（自家 `0` 行） | `25,631` 行（自家 `1,195` 行，含空行共 `25,688`） | 新增 `21,609` 行生成規則 |
| `startup-prof.txt` | 無 | `19,708` 行（自家 `858` 行） | `1.99 MB` 文字檔 |
| `classes.dex` 佈局 | 單檔 `3,618,708` B（`4,555` 類） | 主 DEX `1,873,588` B（`2,266` 類）＋ `classes2.dex` `1,989,164` B（`2,503` 類） | 主 DEX 體積 `-48.2%` |
| 壓縮後 DEX 總計 | `1,757,341` B | `1,881,111` B | `+123,770` B |

這裡面最有趣的就是最後兩行。

原本 `FunnyVote` 因為 code 不多，整包只塞在單一顆 `3.62 MB` 的 `classes.dex` 裡。打開 `dexLayoutOptimization = true` 之後，R8 硬是把它拆成兩顆 DEX：把啟動要碰到的 `2,266` 個 class 擠進 `1.87 MB` 的主 `classes.dex`（未壓縮體積砍掉 **48.2%**），剩下的 `2,503` 個非啟動 class 全部踢去 `classes2.dex`。

拆成兩顆 DEX 也不是沒缺點。

字串表跟型別索引會重複一份，壓縮後的 DEX 總量反而多出約 `124 KB`。`total_classes` 也從 `4,555` 變成 `4,769`（我另外把原本衝突解析到 `1.4.0` 的 `profileinstaller` 明指定成 `1.4.1`，加上 `dexLayoutOptimization` 介入，不過這 `+214` 個 class 的確切來源我沒有再逐一拆開查）。

至於毫秒跑分，我這邊刻意不亂報數字。

API 35 ARM64 模擬器拿來生成 profile 跟驗證 DEX 重排完全沒問題，但跑 `StartupTimingMetric` 會吃 macOS 宿主機 CPU 抖動，所以我在 `StartupBenchmarks.kt` 留好基準測試範本，這輪產 profile 時被自動 skip，真正要看快幾毫秒還是得插實體低階機跑。

所有 57 條既有 JVM 單元測試跑完一樣全綠，改動已經推上 `FunnyVote` 的 `koin-kotzilla-testing` branch（commit `4312086`）。

## 沒上 Google Play 的 APK 跟工控機，第一次啟動其實吃不到 AOT

前面講的「安裝當下就編譯完成」，其實有個隱形前提：你的 app 得是從 Google Play 裝的。

Google Play 會在安裝時順便把打包好的 `.dm`（Dex Metadata）一起丟下去，ART 才有機會在首次啟動前就做完 AOT。

如果你跟我一樣有在碰企業內發 APK、MDM 或前一篇聊過的 Android 門禁／Kiosk 工業機（`#1750`），通常都是直接 sideload APK 或燒進映像檔，現場根本沒有 Play Store 幫你派 `.dm`。

這時候雖然 APK 裡有塞 `baseline.prof`，`ProfileInstaller` 也只會在**第一次啟動之後**才在背景把 profile 寫進裝置，實際跑 AOT 編譯還得等 ART 的背景 dexopt（通常是閒置或充電的時候）。

首次開機那一發還是硬吃純 JIT，要等到第二次以後啟動才有機會吃到 AOT。(除非產線腳本或系統廠幫你連 `.dm` 一起帶，或者裝完手動補 `cmd package compile -m speed-profile <package>`)

另外 profile 也不是越大越好。

我們這個只有幾支畫面的小 app，隨便錄兩條流程就吐了 `21,609` 行 `baseline-prof.txt` 跟 `19,708` 行 `startup-prof.txt`；如果把冷門錯誤頁跟設定流程全錄進去，最後只會拖慢安裝期 `dex2oat` 跟撐大 `.odex` 磁碟空間，對空間吃緊的入門機反而是負擔。

小 app 留一條冷啟動＋一條主流程就夠了，剩下的交給時間。

## 參考資料

- [What to Expect From a Baseline Profile in a Small App (Kevin Desai, ProAndroidDev)](https://proandroiddev.com/what-to-expect-from-a-baseline-profile-in-a-small-app-dad2fa8898be)
- [Create Baseline Profiles (Android Developers)](https://developer.android.com/topic/performance/baselineprofiles/create-baselineprofile)
- [Startup Profiles & DEX layout optimization (Android Developers)](https://developer.android.com/topic/performance/baselineprofiles/dex-layout-optimizations)
- [FunnyVote (koin-kotzilla-testing branch, commit 4312086)](https://github.com/boochlin06/FunnyVote/tree/koin-kotzilla-testing)
- [proguard-android-optimize.txt 跟 R8 Full Mode 都不開，ANR 跟 APK 體積當然一路長](https://boochlin.com/?p=1720)
- [Android 工業機與門禁機怎麼鎖成 Kiosk 桌面：Device Owner、LockTaskMode 跟工程維護後門](https://boochlin.com/?p=1750)
