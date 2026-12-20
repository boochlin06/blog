# 1,000 萬行老專案怎麼不靠重寫砍掉 32% ANR：看 Grab 用 R8 Full Mode 跟 Baseline Profiles 瘦身

> 原文網址：https://boochlin.com/?p=1720
> 發布日期：2026-12-20
> 文章編號：1720

![10M Lines, -32% ANRs — R8 Full Mode and Baseline Profiles 封面](../../assets/images/grab_r8_pgo_cover.webp)

寫到一定年紀的 android 專案，最後幾乎都會長出一樣的毛病。

ANR 變高、APK 越長越大、冷啟動一年比一年慢，而且每次想動刀，想到裡面堆了十年的歷史包袱就又把 IDE 關掉，Grab 這種橫跨 8 個國家、同時塞了外送、叫車跟金融服務的 superapp 更是把這個狀況放大到極致：十年老 codebase、超過 1,000 萬行 code、數百個第三方 lib，甚至連 build 系統都是混合的（debug 跑 Bazel，R8 release 跑 Gradle，遠端 CI 跑一次實驗性 R8 變更最高要等 2 小時）。

直接叫團隊停下來重寫是不可能的，我猜沒哪間公司敢點頭。

好啦，回到 build 跟執行期瘦身本身。

## 每次一上版 ANR 就往上飆的原因

Grab 的 Pax App Core 團隊之前遇到一個很規律的現象，幾乎每週一釋出版本，可感知 ANR 就會跟著拉出一根尖峰。

主因倒不是突然有人寫了啥死鎖，是冷啟動的時候要讀太多 DEX 檔。

雖然 Google Play 本身有 Cloud Profiles 會幫常見流程做雲端預編譯，但它涵蓋不到 Grab 自己的關鍵啟動路徑（例如啟動當下要先把 Dagger 依賴圖建起來）。沒被蓋到的路徑就只好等使用者手機裝完之後，隔個幾天慢慢靠 JIT 跟背景編譯補起來。

於是每次上版，所有人等於重新吃一遍 JIT。

我自己覺得這才是大專案最吃虧的地方。

補上自訂 Baseline Profiles 跟 Startup Profiles 之後，等於直接把那些關鍵啟動路徑餵進 Google Play Cloud Profiles，安裝完當下就編譯成機器碼。

光是把啟動熱路徑補進去，再搭 R8 瘦身，冷啟動就立刻快了 27%（其中 R8 佔 12%，Baseline Profiles 佔 15%），每週上版後的 ANR 尖峰也基本消掉了。

## 分三個階段開，不要第一天就全開炸給自己看

面對 1,000 萬行 code，Grab 沒有一次梭哈，而是拆成三個階段慢慢收斂。

### 第一階段（2025）：R8 Compat Mode ＋ Baseline / Startup Profiles

第一步就是把古老的預設 ProGuard 設定檔換成 `proguard-android-optimize.txt`，正式打開 R8 shrink 跟 optimize，同時維持 Compat Mode 避免十年反射坑一次全爆，並一起帶上 Baseline Profiles 跟 Startup Profiles。

這輪上線直接交出約 25% 可感知 ANR 下降、16% 下載體積縮減、約 27% 冷啟動縮短。

CP 值算很高了。

### 第二階段（2026）：切換 R8 Full Mode

隔了 9 個月才切去 R8 Full Mode。主流的 Retrofit、Firebase 跟 Jetpack Compose 因為內建 consumer rules 夠完整，基本沒卡什麼關。

最麻煩的是反射重災區。

Grab 踩到兩個典型坑。一個是 JSON 解析，直接升最新版 Gson 改吃官方的 consumer keep rules 解決；另一個是 Java dynamic proxies，因為執行期才用反射動態生出介面實作，R8 編譯期根本看不到，會直接把它砍掉或改名，App 一跑就 crash。

最懶的做法是整包 `com.company.**` 寫一條超大 keep rule 放過它 (說真的我以前趕進度也很想這樣寫)。

但那樣體積就白瘦了。

Grab 的做法是把實際用到反射的介面抽出來，只寫精準的 targeted keep rule，結果 Full Mode 又多賺到 10% ANR 下降、14% 體積縮減跟 10% 冷啟動加速。

這時候跑出來的分數長這樣：Optimization 72%、Shrinking 73%、Obfuscation 79.6%。

還沒到底，代表舊的 keep rules 裡還是躺了一堆沒必要留著的東西。

### 第三階段：用 R8 Configuration Analyzer 修剪 keep rules

最後這階段比較像持續大掃除，Grab 開始接 R8 Configuration Analyzer 去量每一組規則到底擋掉了多少空間，把陳舊過寬的 keep rules 一條條剪掉。

三項分數跟著往上推：Optimization 從 72% 拉到 78.2%、Shrinking 從 73% 拉到 79.1%、Obfuscation 從 79.6% 拉到 81.7%，下載體積又再擠掉約 3.6%。

三階段累計下來，可感知 ANR 降了約 32.5%（官方標題取 32%），下載體積少了約 30.3–30.4%，冷啟動快了約 35%。

另外團隊也規劃在 CI pre-merge 掛自動護欄，之後只要有人想新增 keep rule 就得寫清楚理由並通過 review，順便把 R8 分數丟上看板追蹤，免得改了半年又退回去。

(老實說這招我自己蠻喜歡的，keep rule 這種東西跟註解一樣，通常只有人敢加沒人敢刪。)

![Grab R8 Full Mode 與 Baseline Profiles 三階段瘦身成效圖解](../../assets/images/grab_r8_pgo_pipeline_diagram.webp)

```kotlin
// build.gradle.kts (release 設定範例)
android {
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
}
```

如果要切 R8 Full Mode，記得去 `gradle.properties` 檢查有沒有陳年留下來的 `android.enableR8.fullMode=false`（AGP 8 以上預設就是開啟狀態，刪掉或改成 `true` 即可）。

```pro
# 不要這樣整包豁免，shrink 效果直接沒一半
# -keep class com.example.legacy.** { *; }

# 針對 dynamic proxy 反射介面只留必要簽章
-keep interface com.example.legacy.proxy.PaymentService { <methods>; }
-keepclassmembers class * implements com.example.legacy.proxy.PaymentService {
    <methods>;
}
```

## 千萬行專案上線，測試跟除錯怎麼撐

理論寫起來很順，但實際在這種量體上開 R8 Full Mode，我自己看來有三個很現實的工程問題躲不掉。

第一個是測試。一千萬行 code 不可能每條路徑都人工測完，Grab 的做法很務實，只把測試火力集中在「這輪剛收窄 keep rule 涵蓋到的程式碼」，邊縮邊驗，不要試圖一次包山包海。

第二個是 2 小時的 CI 迴圈。因為 debug 走 Bazel、release 才走 Gradle R8，平常工程師根本等不及每次實驗都跑 2 小時遠端 CI。他們就把每日 QA build 對齊正式版 R8 行為，同時讓 CI 自動留存 `mapping.txt` 跟 `configuration.txt`，出事不用重新等一輪 build。

第三個是解混淆。混淆過後的 stack trace 我才不想肉眼猜，直接在 Gradle 自動把 mapping 檔上傳給 Firebase Crashlytics，同時把 deobfuscation mapping 一起包進 Google Play Console，crash 進來就能直接看原始行號。

## 現在更該在意「每行 code 多少 KB」

還有一個我蠻有感的長期觀察。

Grab 拿開源工具 `app-sizer` 算 Kotlin/Java 對下載體積的貢獻，再除以主程式 Kotlin 行數（用 `cloc` 算，排除 test、mock、sample 模組），發現開啟 R8 之後，永久壓低了「每增加一行 code 會膨脹多少下載體積」的邊際成本。

放到現在 AI 輔助寫 code 的環境來看特別有感。

code 產出速度比以前快太多了，沒開 R8 的話下載體積就是等比例往上噴，開了至少能讓成長斜率壓得扁很多。

個人覺得就算沒一千萬行 code、沒用 Bazel 混合建置，`proguard-android-optimize.txt`、Baseline Profiles 跟精準 keep rule 這三件事，幾萬行的小專案照做一樣吃得到甜頭。

(當然如果是剛開的 prototype 就算了，先跑起來比較重要。)

## 參考資料

- [Grab Reduces ANRs by 32% and improves startup time by 35% with R8 and Profile guided optimization](https://developer.android.com/blog/posts/grab-r8-profile-guided-optimization-anr-startup-time)
- [R8 Optimizer Official Documentation](https://d.android.com/r8)
