# Funny vote APP – 五美元主機關機後，用 Firebase 雲端換心雜記（七）

> 原文網址：https://boochlin.com/?p=1313
> 發布日期：2026-09-14
> 文章編號：1313

---

![Funny Vote Firebase 雲端換心旗艦封面](../../assets/images/post1313_firebase_banner.png)

上一篇把十年前的畫面全部搬進 Material 3 之後，才想到一件最尷尬的事，當年每個月花 5 美元租的那台海外 VPS 早就關機了。

以前為了讓 Funny Vote 能上線，我自己在那台機器上裝了 MySQL、PHP 跟陽春的 REST API，後來 App 下架加上工作忙，信用卡過期沒補刷，主機商早就把虛擬機格式化收走了（連一點備份都沒留下）。

現在要我為了個 side project 重新租 Linux、配 Nginx、搞 SSL 憑證再重寫一套 CRUD，光想就懶。

不過不能連網同步的投票 App 根本沒辦法玩，最後還是切了 [feature/firebase-backend 分支](https://github.com/boochlin06/FunnyVote/tree/feature/firebase-backend)，直接拿 Firebase Serverless 當後端，雲端規則跟種子腳本則另外放進 [funnyvote-backend](https://github.com/boochlin06/funnyvote-backend)。

---

## 先砍自己一刀：把剛寫完的 800 行 Room 全刪了

決定改用 Cloud Firestore 之後，第一個糾結的地方其實是上一篇才辛辛苦苦接完的 Room 本地資料庫，到底要不要留著？

照很多架構範本畫法，都會建議疊一整條：`Firestore ➔ Network DTO ➔ Repository ➔ Room Entity ➔ Room DAO ➔ Domain Model ➔ UiState`。

盯著這串看十分鐘，我直接決定全刪了。

原因很單純，Firestore 的 android SDK 本身就內建了本地離線持久化引擎（`persistentCacheSettings`），底層一樣幫你把查詢跟寫入存進本地 SQLite，斷網照樣能讀能寫，網路回來自己做背景同步跟衝突處理。如果在外面硬疊一層 Room，不只平白多養八百多行 DAO、Entity 跟 Mapper，還要自己寫監聽把 Snapshot 倒進 Room 再讀出來，更麻煩的是 App 裡同時會有兩套本地資料庫，網路一抖反而不知道要信誰。

最後乾脆直接把 Room 整包移除，用 Firestore 原生離線快取當單一事實來源就好：

```kotlin
// 在 FunnyVoteApplication.kt 開啟 Firestore 本地離線快取
val firestoreSettings = firestoreSettings {
    setLocalCacheSettings(persistentCacheSettings {
        // 給 100MB 本地快取上限，斷網一樣秒開
        setSizeBytes(100L * 1024 * 1024)
    })
}
Firebase.firestore.firestoreSettings = firestoreSettings
```

砍完這層，資料層程式碼少了快 40%，清爽很多。

---

## 免費額度省著用：反正規化省掉快九成讀取

Firestore 計費方式很直白，就是算 Document 讀取次數。

免費額度每天 50,000 次讀取，對 side project 來說其實很夠用，但如果照以前寫關聯式資料庫的習慣亂設計，一樣很快被刷爆。

以前用 MySQL 習慣正規化，直覺會拆一個 `polls` 集合存標題跟作者，底下掛一個 `options` 子集合存選項跟票數。假設首頁一次列 20 筆熱門投票、每筆投票平均有 4 個選項，每張卡片又要畫出前兩名領先選項，算一下就很嚇人：

查 20 筆 `polls` 先花 20 次讀取，再為了各筆的選項去查 20 個子集合（平均每筆 4 個選項就是 80 次），使用者首頁隨手下拉刷新一次，80 到 100 次讀取直接蒸發。

這種寫法免費額度大概半天就被刷光。

最後改走 NoSQL 常見的反正規化作法，把首頁卡片會用到的前兩名選項摘要 `topOptions` 直接塞進主文件：

```kotlin
// 投票主文件直接內嵌前兩名選項摘要，首頁一次查完
data class FirestorePoll(
    val pollId: String = "",
    val title: String = "",
    val authorName: String = "",
    val totalVotes: Int = 0,
    val topOptions: List<OptionSummary> = emptyList(),
    val searchKeywords: List<String> = emptyList()
)
```

有人投票的時候，在雲端 Transaction 幫選項加票順手更新一下主文件的 `topOptions`。

這樣首頁載入 20 張卡片就穩穩只花 20 次讀取，讀取量直接少掉快九成。

照這消耗速度，免費額度夠這支 App 跑很久了。

---

## Firestore 不能做 LIKE 搜尋，只好自己切詞

另一個卡比較久的是搜尋框。

以前在 MySQL 隨手寫句 `WHERE title LIKE '%關鍵字%'` 就收工了，換到 Firestore 才知道它只支援字首比對，不支援中間模糊搜尋，想打「AI」或「投票」去找「2026 最新 AI 投票」完全查不到。

官方建議去接 Algolia 或 ElasticSearch。

但一個沒賺錢的 side project 怎麼可能為了搜尋框去付錢接 SaaS。

後來土砲了一招，在建立投票時先在 client 端把標題切成關鍵字陣列存進 `searchKeywords`。唯一要注意的是中英混排不能整段硬切兩字元，英數先用 Regex 抓完整單詞跟前綴，中文字元再做 Bi-gram 滑動視窗切分：

```kotlin
// 建立投票時順手產生中英混排的搜尋索引陣列
fun generateSearchKeywords(title: String): List<String> {
    val clean = title.lowercase().trim()
    val set = mutableSetOf<String>()

    // 1. 抽出英數單詞與前綴
    val words = Regex("[a-z0-9]+").findAll(clean).map { it.value }
    words.forEach { word ->
        set.add(word)
        for (i in 1..word.length) set.add(word.substring(0, i))
    }

    // 2. 中文字元單字與雙字元滑動切分
    val cjk = clean.replace(Regex("[a-z0-9\\s]"), "")
    for (i in 0 until cjk.length) {
        set.add(cjk[i].toString())
        if (i + 1 < cjk.length) set.add(cjk.substring(i, i + 2))
    }
    return set.toList()
}
```

搜尋時直接拿 `whereArrayContains` 下去查：

```kotlin
// 靠陣列索引直接查，不用額外接付費搜尋服務
firestore.collection("polls")
    .whereEqualTo("security", "00")
    .whereArrayContains("searchKeywords", query.lowercase())
    .limit(20)
```

土砲歸土砲，但對投票標題這種短字串完全夠用，速度也很快，重點是免錢。

---

## 加密投票別再把明文傳回手機比對

原版 Funny Vote 有一個「加密投票」功能，發起人設密碼，知道密碼的人才能進來投。

回頭翻十年前的舊 code 差點笑出來，當年竟然直接把密碼明文跟著 API 傳回手機，再在 App 裡寫 `if (input == poll.password)` 比對。

現在看真的有夠敢寫。

這次換 Firestore 順便改掉，主文件 `polls/{pollId}` 裡面完全不放密碼，建立時改成算 `SHA-256(pollId:password)` 加鹽雜湊存進獨立的 `secure_polls` 集合，再把 `firestore.rules` 裡該集合的 `list` 權限直接關死，只開知道文件 ID 的精確 `get`。

這樣就算有人側錄封包或想暴力遍歷，猜錯密碼連一筆資料都碰不到。

---

## 實機跑起來的感覺

整個雲端換心前後大概花了兩週，最後拿 Samsung S23 跟另一支測試機切不同網路測，這邊一點投票，另一支手機上的長條圖馬上跟著動，把 Wi-Fi 關掉一樣能秒開看快取跟離線投票，連上網自己同步回去。

十年前自己亂刻的 side project，從 Java、MVP、Kotlin、Compose、MVI 一路改到現在的 Firebase，平穩跑在 2026 年的 android 16 手機上，其實還蠻有成就感的。

這系列剩下最後一篇，不聊純 UI 或後端了，想換個角度記一下這輪跟 Codex 協作時抓出來的幾個資安跟並發坑。
