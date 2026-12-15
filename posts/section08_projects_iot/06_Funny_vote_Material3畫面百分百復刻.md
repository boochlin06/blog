# Funny vote APP – 用 Material 3 把十年前的畫面全部補齊（六）

> 原文網址：https://boochlin.com/?p=1299
> 發布日期：2026-09-14
> 文章編號：1299

---

![Funny Vote Material 3 畫面復刻旗艦封面](../../assets/images/post1299_material3_banner.png)

上一篇把 MVI 接完之後，專案底層其實跑起來沒什麼問題了，本來想說寫完紀錄就能先放著，但自己打開 App 看了一會兒又覺得怪怪的。

網路上很多把老專案拿來翻新的 repo（特別是標榜換成 Compose 加 Coroutines 那種），點進去常常只留一個陽春列表，原本有的新手教學、分享彈窗跟各種子頁面全被砍光光。我翻了一下十年前自己熬夜刻的 1.0 版，好歹也有 6 頁導覽教學、社群分享彈窗、四層關於頁面跟投票排序按鈕，全部刪掉只剩一個首頁列表實在有點偷工減料。

所以又開了 [modern-android 分支](https://github.com/boochlin06/FunnyVote/tree/modern-android)，乾脆用純 Compose 加 Material 3，把當年有做過的畫面一個一個補回來。

---

## 先盤點當年到底刻了多少頁

沒翻舊專案之前，我其實也忘了以前寫了這麼多 Activity，把清單整個拉出來整理，大概分成五大塊：

```text
[Funny Vote 完整功能樹]
├── 啟動與引導
│    ├── WelcomeScreen (Logo 淡入淡出與 1.2 秒無縫過渡)
│    └── TutorialScreen (6 頁經典功能導覽、動態指示點、雙向滑動)
├── 首頁中樞 (HomeScreen)
│    ├── PromotionCarousel (焦點話題自研無廣告輪播橫幅)
│    ├── 3 大分類分頁 (熱門排行 / 最新上架 / 我的收藏)
│    └── ShareBottomSheet (自訂社群分享彈窗：FB/LINE/Twitter/複製)
├── 投票詳情 (VoteDetailScreen)
│    ├── 規則說明彈窗 (起訖時間、投票限制、安全模式)
│    ├── 動態即時排序 (得票數升降冪動態重排)
│    └── 自由新增選項 (合法規則下即時動態擴充選項)
├── 個人中心 (ProfileScreen)
│    ├── 雙 Tab 歷史 (我發起的 / 我收藏的)
│    └── 修改個人暱稱與頭像持久化
└── 系統與條款 (AboutScreen)
     ├── AboutAppScreen (版本與理念)
     ├── AuthorInfoScreen (作者經歷與社群)
     ├── LicenceScreen (第三方開源元件授權)
     └── ProblemScreen (常見問題與使用 FAQ)
```

不用寫任何 XML，全部用 Material 3 補完這堆頁面，前前後後花了我好幾個禮拜的零碎時間。

下面挑三個改起來比較有感的地方記一下。

---

## 6 頁新手導覽：HorizontalPager 省掉一堆苦工

十年前為了做這 6 頁第一次進 App 的新手導覽，要在 java 裡寫 `ViewPager` 配 `PagerAdapter`，還要去 XML 手刻六個圓點的 Shape Drawable，最後在 `onPageScrolled` 裡面算偏移量換顏色。

現在光想就累。

換到 Compose 之後直接上官方的 `HorizontalPager` 簡單非常多，比較要注意的就是滑到第 6 頁時右下角按鈕要從「下一頁」變成「立即體驗」，還有頂部隨時可以按 SKIP，按下去順手把已讀旗標寫進 DataStore 就跳進首頁：

```kotlin
// 6 頁新手導覽的 Compose 寫法
@Composable
fun TutorialScreen(onFinishTutorial: () -> Unit) {
    val pagerState = rememberPagerState(pageCount = { 6 })
    val coroutineScope = rememberCoroutineScope()

    Scaffold(
        topBar = {
            TutorialTopBar(onSkip = onFinishTutorial)
        },
        bottomBar = {
            TutorialBottomBar(
                pagerState = pagerState,
                onNext = {
                    coroutineScope.launch {
                        if (pagerState.currentPage < 5) {
                            pagerState.animateScrollToPage(pagerState.currentPage + 1)
                        } else {
                            onFinishTutorial()
                        }
                    }
                }
            )
        }
    ) { padding ->
        HorizontalPager(
            state = pagerState,
            modifier = Modifier.fillMaxSize().padding(padding)
        ) { page ->
            TutorialPageContent(pageIndex = page)
        }
    }
}
```

不用寫 Adapter 也不用管 Drawable 狀態，滑起來直接跑滿 120fps。

---

## 拔掉 AdMob，自己寫一個不會搶手勢的輪播橫幅

以前做 side project 總幻想放個廣告條就能賺點零用錢（事實證明一個月連兩杯咖啡都賺不到），當年首頁頂部塞了一條 Google AdMob，畫面醜不說，還常常拖慢啟動速度。

這次乾脆直接把 AdMob 整包拔掉，改成純 Compose 寫的焦點話題輪播 `PromotionCarousel`。

寫自動輪播有兩個坑很容易踩到。第一個是只寫 `delay(4500)` 然後換頁，結果你手指正按著卡片往左拖，背景時間一到突然 `animateScrollToPage` 把畫面硬扯走，手勢直接卡死，所以一定要加 `!pagerState.isScrollInProgress` 擋一下。

第二個坑更陰險，如果 `LaunchedEffect` 的 key 只寫 `pagerState`，首次進畫面時 Room 資料還沒回來、`promotions` 是空的，協程就會一直抓著過期的空清單，之後資料到了輪播也不會動（或是資料變少時算出越界頁碼），所以記得把 `promotions.size` 也放進 key，而且至少兩筆資料才輪播：

```kotlin
// 零廣告焦點話題輪播（拖曳時暫停，並隨資料筆數重啟計時避免抓到舊清單）
@Composable
fun PromotionCarousel(
    promotions: List<Promotion>,
    onPromotionClick: (Promotion) -> Unit
) {
    val pagerState = rememberPagerState(pageCount = { promotions.size })

    LaunchedEffect(pagerState, promotions.size) {
        if (promotions.size <= 1) return@LaunchedEffect
        while (true) {
            delay(4500)
            if (!pagerState.isScrollInProgress) {
                val nextPage = (pagerState.currentPage + 1) % promotions.size
                pagerState.animateScrollToPage(nextPage)
            }
        }
    }

    Column(modifier = Modifier.fillMaxWidth()) {
        HorizontalPager(state = pagerState, modifier = Modifier.height(180.dp)) { page ->
            PromotionCard(
                promotion = promotions[page],
                onClick = { onPromotionClick(promotions[page]) }
            )
        }
        CarouselDotsIndicator(total = promotions.size, current = pagerState.currentPage)
    }
}
```

拔掉廣告 SDK 之後，首頁乾淨又開得快。

---

## 補上 Room 快取接上 MVI

畫面都補完之後，為了避免一斷網就整頁空白，我順手把全部頁面都補了 Room 本地資料庫，接在 MVI 前面當單一事實來源（SSOT）：

```mermaid
flowchart LR
    RemoteAPI["遠端 API"] -->|背景無感同步| RoomDB["Room 本地資料庫 (SSOT)"]
    RoomDB -->|Flow 響應式串流| Repository["VoteRepository"]
    Repository -->|不可變領域實體| ViewModel["MVI ViewModel"]
    ViewModel -->|UiState 重組| Screen["Compose 畫面"]
```

流程很單純，打開 App 先直接吃 Room 裡的快取資料所以能 0ms 秒開，同時 Repository 在背景去抓遠端資料寫進 Room，Flow 偵測到變動就自己推新清單給 ViewModel 重畫畫面。

（雖然當下覺得這套 Room 接得蠻順的，結果下一篇換成 Firebase 的時候我又親手把它全部砍掉了，這也是後話。）

---

## 畫面全部做完，結果遇到一個尷尬的事

把這五大塊十幾個畫面跟彈窗全都補進 Material 3 之後，拿在手上滑起來確實蠻有成就感的。

但開心沒兩分鐘就撞回現實。

這支 App 底層連的，其實還是 2016 年那台早就不在的老伺服器。也就是說畫面再順、動畫再漂亮，點投票根本沒地方存，開一個新投票傳給朋友，對方手機也完全看不到。

不能連網同步票數的投票 App，說穿了就是個單機展示品而已。

所以下一篇就來看怎麼在不租主機的前提下，開 `feature/firebase-backend` 分支把整顆後端換成 Firebase。
