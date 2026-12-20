# Funny Vote 改版雜記（三）：從 Java 轉 Kotlin，結果 unit test 全紅

> 原文網址：https://boochlin.com/?p=1284
> 發布日期：2022-03-09
> 文章編號：1284

---

![Funny Vote 趣投票 Kotlin 改版旗艦封面](../../assets/images/post320_funny_vote_banner.png)

上一篇講完 MVP 跟單元測試之後，文末隨口說要把 kotlin 版本放到下一篇再聊，結果拖著拖著又過了好幾個月。

這段紀錄其實是 2018 年 9 月初的事，當時 Google I/O 剛把 kotlin 拉成 android 官方一級語言沒多久，身邊寫 android 的幾乎都在討論要不要轉，我自己看著 Funny Vote 裡面八十幾個 java 檔案，每天光是看 getter、setter、空指標檢查跟一堆 ButterKnife 寫法就有點煩，想說乾脆切個 [mvp_kotlin 分支](https://github.com/boochlin06/FunnyVote/tree/mvp_kotlin)，趁週末把專案全部轉成 kotlin 1.2 試試看（本來還天真以為轉一轉兩天就能收工，結果後面踩坑花的時間比想像久很多）。

基本語法那些看官方文件很快就會了，我就不重講了。這篇主要記一下 2018 年 9 月 3 日到 9 月 5 日凌晨這三天，把整包 java 搬到 kotlin 實際踩到的幾個問題，特別是轉完一跑 unit test 直接全紅那段。

---

## 前兩天其實很順：POJO 縮水跟 Synthetics

剛開始轉的時候心情確實蠻好的。

最有感的是原本的 POJO，以前寫一個 `VoteData`，檔案動不動兩百行，裡面八成都在重複寫 getter、setter、`equals()` 跟 `hashCode()`，換成 kotlin 的 `data class` 之後直接縮成四行：

```kotlin
// 四行取代原本兩百行 Java 樣板，copy()、toString() 順便送你
data class VoteData(
    val voteKey: String,
    val title: String,
    val isMultiChoice: Boolean = false,
    val maxOptions: Int = 1
)
```

超清爽。

另外一個當時很紅的東西是 Kotlin Android Extensions（大家常叫 Synthetics），只要在 `build.gradle` 加外掛，Activity 裡面 import layout 之後，XML 元件的 ID 就能直接拿來當變數用，連 ButterKnife 整包都可以拔掉：

```kotlin
// 不用 findViewById 也不用 @BindView，直接拿 XML ID 來用
override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setContentView(R.layout.activity_main)

    txtTitle.text = "Funny Vote 趣投票"
    btnSubmit.setOnClickListener { doSubmit() }
}
```

把整排 `@BindView` 刪光的時候真的蠻開心的。

不過才爽不到兩天，馬上就撞牆了。

---

## Synthetics 遇到 include 直接噴 NPE

把投票詳情頁 `VoteDetailContentActivity` 轉完 kotlin，裝到實機上一點進去，直接 `NullPointerException` 閃退。

當下真的傻眼。

不是說 kotlin 有 null safety 嗎，我這邊型別連問號都沒加，怎麼還會噴 NPE？我還特地去翻當年自己打在記事本裡的第一行筆記，連錯字都還留著：
`android kotlin extension include xml with id name with id 感覺很像藥不能有include id 才行`

出事的 layout 長大概這樣：

```text
activity_vote_detail.xml
 ├── Toolbar (id: toolbar)
 ├── ViewPager (id: viewPager)
 └── <include layout="@layout/include_author" android:id="@+id/include_author" />
       └── (include_author.xml 裡面還有一個 id 叫 imgAvatar 的元件)
```

後來反編譯看 Synthetics 產出來的 java bytecode 才搞懂它在幹嘛，原來它只是在 Activity 裡面偷塞了一個 `HashMap` 快取，底層還是在跑 `findViewById`：

```java
// Kotlin Synthetics 背後自動產生的快取查表
private HashMap _$_findViewCache;
public View _$_findCachedViewById(int id) {
    if (_$_findViewCache == null) _$_findViewCache = new HashMap();
    View view = (View) _$_findViewCache.get(id);
    if (view == null) {
        view = findViewById(id);
        _$_findViewCache.put(id, view);
    }
    return view;
}
```

坑就出在 `<include>` 上面，當外層 `<include>` 設了 id、裡面的根 layout 又設了 id 時，外掛產出來的靜態屬性解析會錯亂，直接從外層拿 `findViewById(R.id.imgAvatar)` 查不到就回傳 `null`，編譯期又相信外掛給的是非空型別，跑起來拿到 `null` 呼叫方法當場就爆了。

所以說語法糖包得再好，底層 View 階層的規則還是躲不掉。

---

## 第三天凌晨的大坑：單元測試全部紅燈

畫面問題修完還算好處理，真正花時間的是第三天凌晨三點。

上一篇才說 MVP 解耦就是為了好好寫 unit test，結果把 Presenter 轉成 kotlin 之後順手跑了一次 `./gradlew testDebugUnitTest`，整個終端機直接一片紅。

一個綠燈都沒有。

往下看 stack trace，其實就是兩個跨語言的地雷同時爆開。

第一個是 kotlin 所有的 class 跟 method 預設都是 `final`（以前寫 java 習慣預設全部都能繼承），但 2018 年用的 Mockito 1.x / 2.x 早期版本底層是靠 CGLIB 或 Byte Buddy 產生子類別來做 mock，碰到 final class 直接報錯 `Cannot mock/spy class UserPresenter because it is final!`。

第二個是 `Mockito.any()` 跟 kotlin 的非空檢查打架，以前寫測試都很習慣這樣寫：

```kotlin
verify(mockView).showUser(Mockito.any())
```

但 `Mockito.any()` 是 java 寫的，執行期底層其實直接回傳 `null`，而 kotlin 在呼叫非空參數方法（或在有實作 body 的 kotlin 類別方法第一行）會透過 `Intrinsics` 做非空檢查，比如：

```java
Intrinsics.checkParameterIsNotNull(user, "user");
```

呼叫端對 platform type 也會補 `checkExpressionValueIsNotNull`，於是 `Mockito.any()` 一吐 `null` 進去馬上就被擋下來，直接丟 `IllegalArgumentException` 或 `Mockito.any() must not be null`。

那天一直弄到 2018/9/5 凌晨三點半，在 commit `0853e4b` 裡用了兩招一起解掉。

第一招是在 `app/src/test/resources/mockito-extensions/org.mockito.plugins.MockMaker` 建一個設定檔，裡面就寫一行：

```text
mock-maker-inline
```

開了這個之後 Mockito 會改走 Java Agent 的 bytecode instrumentation，不用繼承子類別就能直接 mock final class。

第二招是自己刻了一個 `MockitoKotlinHelpers.kt`（放在 `src/test/java/com/heaton/funnyvote/` 底下），利用 kotlin 泛型預設上限是 `Any?` 的特性把 `Mockito.any()` 包一層：

```kotlin
// 2018 年寫在 MockitoKotlinHelpers.kt 的小工具
// 靠泛型上限為 Any? 繞過 kotlin 的非空檢查插樁
fun <T> any(): T = Mockito.any<T>()

fun <T> eq(obj: T): T = Mockito.eq<T>(obj)

fun <T> capture(argumentCaptor: ArgumentCaptor<T>): T = argumentCaptor.capture()
```

把測試裡的 `Mockito.any()` 全換成自己包的 `any()` 後重跑，終於全部綠燈了。

看到 `BUILD SUCCESSFUL` 跳出來的時候天都快亮了，過程很煩但解掉那瞬間還是蠻爽的。

---

## 沒有協程的時候，非同步先土砲頂著

測試修完剩下最後一個決定：非同步工作要怎麼處理。

2018 年那時 `AsyncTask` 剛被廢掉，kotlin coroutines 在 1.2 版還掛著 `Experimental` 標籤，連 `viewModelScope` 都還沒有，這種實驗性質的東西我實在不太敢拿來改整個專案（怕之後升級大改又要重寫）。至於 RxJava，就像上一篇講的，Funny Vote 就是個中小型 side project，只為了幾支本地資料庫跟 API 呼叫就把介面全部改成 `Observable` 跟 `Single`，我覺得有點太重了。

最後還是走務實路線，自己寫了一個小小的 `AppExecutors.kt` 管磁碟、網路跟主執行緒三條路就好：

```kotlin
// 2018 年用的輕量執行緒調度器：diskIO / networkIO / mainThread
class AppExecutors(
    private val diskIO: Executor = Executors.newSingleThreadExecutor(),
    private val networkIO: Executor = Executors.newFixedThreadPool(3),
    private val mainThread: Executor = MainThreadExecutor()
) {
    fun diskIO(): Executor = diskIO
    fun networkIO(): Executor = networkIO
    fun mainThread(): Executor = mainThread

    private class MainThreadExecutor : Executor {
        private val mainThreadHandler = Handler(Looper.getMainLooper())
        override fun execute(command: Runnable) {
            mainThreadHandler.post(command)
        }
    }
}
```

配 kotlin 的 trailing lambda 寫起來其實就夠乾淨了，比以前 java 那堆匿名 callback 順眼太多：

```kotlin
// 還沒上協程之前，夠用又好懂的非同步寫法
override fun getUserData() {
    view.showProgress(true)
    appExecutors.networkIO().execute {
        val user = userDataRepository.getUser()
        appExecutors.mainThread().execute {
            view.showProgress(false)
            user?.let { view.showUser(it) } ?: view.showError("User not found")
        }
    }
}
```

寫 unit test 也省事，直接塞一個同步執行的 `InstantExecutor` 進去就能秒跑完。專案不大，能跑好改比較實在。

---

## 後話

整個 `mvp_kotlin` 分支前後弄了一個禮拜，八十幾個檔案全部轉完，總行數少了快 35%（大部分都是刪掉 POJO 跟 findViewById 樣板），線上 NPE 幾乎歸零，單元測試覆蓋率維持在 80% 以上。

不過現在回頭看當年踩的這些坑，其實全變時代的眼淚了。

Synthetics 後來被 Google 正式廢棄換成 ViewBinding 跟 Compose；凌晨三點半搞的 `mock-maker-inline` 跟 `MockitoKotlinHelpers`，現在改用 MockK 根本沒這些事；當年因為掛 Experimental 不敢碰的 Coroutines，在 kotlin 1.3 穩定之後也早就變標配了。

太早追新技術大概就是這樣，先幫後面的人把坑踩一輪。這篇先記到這裡，之後隔了好幾年才又回頭把整包 XML 拆掉換 Compose，那段留到下一篇再聊。
