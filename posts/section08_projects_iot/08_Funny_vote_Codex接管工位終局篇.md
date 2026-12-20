# Funny Vote 改版雜記（八）：拉 Codex 一起收尾，順手把 OWASP MASVS 補到滿分

> 原文網址：https://boochlin.com/?p=1315
> 發布日期：2026-09-14
> 文章編號：1315

---

![Funny Vote 終局篇旗艦封面](../../assets/images/post1315_endgame_banner.png)

寫到第八篇，這個系列總算要收尾了。

前面幾篇一直在記怎麼把十年前的老專案搬到 Kotlin、Compose、MVI 跟 Firebase，但老實說，這輪翻修之所以能靠下班零碎時間一路做完，很大一部分是靠把 Codex 拉進來一起寫 code 跟抓 bug。

不過一開始我也偷懶過，想說隨便打兩句 prompt 讓 AI 自己 Vibe Coding 幫我把架構生出來就好，結果跑出來看似編譯會過、畫面也會動，往下細看卻一堆非同步打架跟權限沒擋的爛洞（果然想完全躺平還是沒那麼好康）。

後來改成先由我自己把資料結構跟介面寫死，再讓 AI 在框框裡面寫實作，寫完另外開一個 review 流程逐條抓漏跟跑 OWASP MASVS 掃描，整支 App 才算真的整理到能放心拿來用。這篇就記一下 2026 年這套架構的整體長相、協作過程抓到的四個真實雷點，還有最後把資安掃描補到 100/100 的經過。

相關程式碼一樣放在 [feature/firebase-backend](https://github.com/boochlin06/FunnyVote/tree/feature/firebase-backend) 跟 [modern-android](https://github.com/boochlin06/FunnyVote/tree/modern-android)。

---

## 從頭來看，現在整套架構只剩四層

十年前我租 VPS、裝 Nginx、手寫 PHP 跟 MySQL，android 端手刻 30 份 XML，磨了一整年，最後主機還因為信用卡過期被清空。

現在重新整理完，整個系統拆成四層，維護起來輕很多：

```mermaid
flowchart LR
    Domain["領域層 (Domain)
最小不可變實體
(零 Android 依賴)"]
    Presentation["UI 宣告層 (Presentation)
Jetpack Compose
(UI = f(State))"]
    Cloud["雲端層 (Cloud Data)
Firebase Firestore
(反正規化 NoSQL)"]
    Defense["資安防禦層 (Defense)
Cloud Storage 壓圖
Security Rules 守門"]

    Domain --> Presentation
    Presentation --> Cloud
    Cloud --> Defense
```

領域層只放不碰 android 框架的不可變實體（`PollEntity`、`OptionEntity`）；畫面層用 Compose 吃單一 `HomeUiState`、`HomeIntent` 跟一次性 `HomeUiEffect`；雲端層靠 Firestore 反正規化文件加即時監聽取代以前笨笨的輪詢；圖片丟 Cloud Storage，權限跟密碼雜湊交給 Security Rules 擋在雲端。

不用自己當主機維運之後，終於可以把時間花在功能本身了。

---

## 要不要先寫 50 頁 SPEC 再餵 AI？老實說不用

中間我有試過照傳統 SDD，想先花兩三天寫一份很詳細的規格書再丟給 AI 寫。

結果超難用。

寫得太細，AI 會硬套一堆不合理的寫法；寫得太粗，它又開始自己腦補一堆我沒要的功能。更現實的是規格書還沒寫到一半我自己就先煩了。

後來發現最省事的作法，其實是自己先手寫幾十行不可變的介面檔案（Contract-First），剩下的交給編譯器跟測試盯著就好：

```kotlin
// 先自己釘死的介面合約：HomeContract.kt
package com.heaton.funnyvote.ui.home

data class HomeUiState(
    val selectedTab: String = "hot",
    val votes: List<VoteWithDetails> = emptyList(),
    val searchQuery: String = "",
    val isSearchActive: Boolean = false,
    val isLoading: Boolean = false,
    val message: String? = null
)

sealed interface HomeIntent {
    data class SelectTab(val tab: String) : HomeIntent
    data class UpdateSearchQuery(val query: String) : HomeIntent
    data class ToggleFavorite(val voteCode: String, val currentFavorite: Boolean) : HomeIntent
    data object Refresh : HomeIntent
}

sealed interface HomeUiEffect {
    data class ShowSnackbar(val message: String) : HomeUiEffect
    data class NavigateToDetail(val voteCode: String) : HomeUiEffect
}
```

把這份 `HomeContract.kt` 釘死再丟給 AI 實作，規定它只能在 `processIntent` 裡用 `copy()` 推新狀態。型別不對或漏掉分支，編譯器馬上就叫了，比寫幾萬字中文規格有用太多。

---

## 協作過程抓到的四個真實地雷

就算介面先寫好，AI 在生命週期、權限跟並發這些邊界還是常常偷吃步。這輪用 Codex 互相 review 抓出四個蠻經典的坑，順手記下來。

### 1. 忘記關 Firestore 監聽器，配額直接被刷爆

詳情頁要做即時開票，AI 很快用 `addSnapshotListener` 接完，表面上票數確實會跟著跳。

但開 Profiler 順手看了一下 code，才發現 `callbackFlow` 裡面漏寫了 `awaitClose { reg.remove() }`。

使用者進出詳情頁十次，背景就掛著十條沒關掉的監聽連線，只要有人投一票就觸發十倍重組，免費讀取配額十分鐘就會被吃光。最後補上 `awaitClose`，並在 ViewModel 層透過 `stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)` 綁住生命週期才修掉：

```kotlin
// 確保下游取消訂閱時立刻移除雲端監聽器
fun observePoll(pollId: String): Flow<Poll> = callbackFlow {
    val reg = firestore.collection("polls").document(pollId)
        .addSnapshotListener { s, e ->
            if (e != null) {
                close(e)
                return@addSnapshotListener
            }
            s?.toObject<Poll>()?.let { trySend(it) }
        }
    awaitClose { reg.remove() }
}
```

### 2. 把刪除權限寫在按鈕上，後端門卻開著（IDOR）

做「建立者可以提前刪除投票」的時候，AI 很貼心地在 UI 上加了判斷，只有作者才看得到刪除按鈕。

但打開 `firestore.rules` 一看，裡面只寫了一行 `allow delete: if request.auth != null;`。

標準的 IDOR 越權漏洞。只在 client 端藏按鈕沒屁用，任何有登入 token 的人都能直接打請求把別人的投票刪光，最後還是要在雲端規則補上 `authorId` 比對：

```javascript
// 雲端規則強制驗證資源建立者必須等於目前登入的 UID
match /polls/{pollId} {
  allow read: if true;
  allow delete: if request.auth != null && resource.data.authorId == request.auth.uid;
}
```

### 3. 改票拆成兩次寫入，弱網跑出負數票

做從選項 A 改投選項 B 的功能時，第一版寫法是直接發兩筆請求，選項 A 減一、選項 B 加一。

網路穩的時候完全看不出問題，但只要弱網或手快連點，第一筆成功第二筆逾時，選項 A 就會一路扣到變 `-1` 票。最後還是老老實實包進 Firestore 的 `runTransaction`，先查原本有沒有投過 A、再檢查 `countA <= 0` 防呆，失敗就整包重試或回滾：

```kotlin
// 用 Transaction 包住改票操作，確認原本票據並避免扣成負數
firestore.runTransaction { tx ->
    val voterSnap = tx.get(voterRef)
    if (voterSnap.getString("votedOption") != optionIdA) return@runTransaction
    val snapA = tx.get(optionRefA)
    val countA = snapA.getLong("voteCount") ?: 0
    if (countA <= 0) throw IllegalStateException("票數不可為負")
    tx.update(optionRefA, "voteCount", countA - 1)
    tx.update(optionRefB, "voteCount", FieldValue.increment(1))
    tx.set(voterRef, mapOf("votedOption" to newOptionId))
}
```

### 4. 為了畫一個圓弧進度條，拉進八年前帶 CVE 的老套件

我想在長條圖旁邊多加一個圓弧進度動效，結果 AI 直接在 `build.gradle.kts` 裡塞了一個八年前的個人套件 `cool-circle-progress`。

依賴掃描一跑馬上跳紅字。

它底層還綁著過期的 Apache HttpClient，帶著兩個遠端程式碼執行 CVE。為了這麼小一個動效去扛供應鏈風險實在太蠢，最後叫它砍掉依賴，直接用 Compose 原生 `Canvas` 畫完，不到 25 行就搞定了：

```kotlin
// 直接用 Compose Canvas 畫圓弧進度條，不拉外部老套件
@Composable
fun VoteCircularProgress(progress: Float, modifier: Modifier = Modifier) {
    val clamped = progress.coerceIn(0f, 1f)
    val animProgress by animateFloatAsState(targetValue = clamped, label = "p")
    Canvas(modifier = modifier.size(64.dp)) {
        drawArc(Color.LightGray, 0f, 360f, false, style = Stroke(6.dp.toPx()))
        drawArc(
            Color.Blue,
            -90f,
            360f * animProgress,
            false,
            style = Stroke(6.dp.toPx(), cap = StrokeCap.Round)
        )
    }
}
```

---

## 順手把 OWASP MASVS v2.0 補到滿分

上面四個坑清完之後，我順便把整支 App 對照 OWASP MASVS v2.0 掃了一輪，把幾個平常寫 side project 很容易漏掉的設定一起收齊。

認證面（MASVS-AUTH）跟上一篇講的一樣，私密投票拔掉 client 端明文比對，改用 `pollId` 當鹽值跑 SHA-256（`hashPollPassword`），雲端只存 hash。

儲存面（MASVS-STORAGE）怕有人塞大圖把雲端流量刷爆，做雙層擋：android 上傳前先等比壓縮到 800px（大概 80 到 150KB），雲端 Storage Rules 再卡死單檔上限 300KB 且必須是圖片 MIME 類型。

程式碼硬化（MASVS-CODE）在 `proguard-rules.pro` 靠 R8 把所有 `Log.*` 跟 `println` 剝乾淨，Manifest 裡加上 `android:allowBackup="false"`，避免透過 ADB 備份把本地資料倒出來。

全部補完再掃一次，MASVS-STORAGE、MASVS-CRYPTO、MASVS-AUTH 跟 MASVS-NETWORK 全過，拿到 100/100。

---

## 十年了，這支 App 總算做完了

這輪翻修跑完，最有感的其實不只是技術從 XML 換到 Compose，而是寫程式的方式真的跟十年前不一樣了。

以前是一行一行自己敲樣板，現在比較像是先把介面跟安全邊界框出來，讓 AI 在裡面寫實作，再用 review 跟自動化掃描盯死角。護欄立好之後寫 side project 輕鬆很多（至少不用再為了三十份 XML 熬夜到天亮）。

看著現在跑在 Samsung S23 android 16 上的 Funny Vote，從十年前的 Java、MVP，一路改到 Kotlin 1.2、Compose、MVI、Material 3、Firebase，走到今天補完資安掃描。

回頭翻 2016 年第一篇雜記的結尾，我當年寫了這句話：

> 「Funny vote 1.0 版開發的故事到這邊算是結束了……不過現在階段我終於可以說：『我做完啦，你要不要一起來玩啊』。」

十年後再看這支老 App，這次是真的可以放心關上電腦了。

這款 App，算是徹底做完了。

（2026 年底更新：嘴上說做完關電腦，結果隔沒多久手又癢起來，拿本地 Room 版的 `modern-android` 切出去拔掉 Hilt 換 Koin 4、接 Kotzilla 還補了四層整合測試，續篇寫在這裡：[Funny Vote 改版雜記（九）：才說收工又手癢，拔掉 Hilt 換 Koin 4、Kotzilla 跟四層整合測試](https://boochlin.com/?p=1684)。）
