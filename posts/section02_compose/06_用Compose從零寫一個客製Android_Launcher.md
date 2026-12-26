# 用 Compose 寫客製 Android Launcher 其實沒多神秘：四個設定跟幾個玩具範例常漏的坑

> 原文網址：https://boochlin.com/?p=1746
> 發布日期：2026-12-27
> 文章編號：1746

![CUSTOM LAUNCHER — COMPOSE HOME SCREEN](../../assets/images/custom_android_launcher_cover.webp)

大家一聽到「客製 Android Launcher」，第一個反應就是覺得那東西碰得很底層，大概得去翻 AOSP 原始碼還是搞一堆系統權限才做得出來。

其實沒有。

把系統桌面當成一個普通的 Compose app 來看，它跟一般 app 差沒多少，核心就是多補幾個 manifest 跟 theme 設定。

不過網路上那些最小可用範例，為了好懂通常會省掉不少實務細節，直接照抄上實機很容易踩到冷啟動卡頓、按 Home 鍵開錯頁、或點 icon 直接 crash 這類鳥事。

省不了。

我這邊整理一下完整骨架，順便把幾個我自己寫的時候絕對會順手補起來的坑講清楚。

![Custom Android Launcher Pipeline (Compose)](../../assets/images/custom_android_launcher_diagram.webp)

## 把普通 App 變成桌面：HOME、DEFAULT 跟 singleTask

預設的 Android 專案在 `MainActivity` 裡只會有 `ACTION_MAIN` 跟 `CATEGORY_LAUNCHER`，意思只是「請把我的 icon 放進桌面抽屜」。

想讓系統承認你是「桌面候選人」，在 `AndroidManifest.xml` 補上 `HOME` 跟 `DEFAULT` 兩個 category 就行，順便把 `android:launchMode` 設成 `singleTask`：

```xml
<activity
    android:name=".MainActivity"
    android:exported="true"
    android:launchMode="singleTask"
    android:theme="@style/Theme.SampleLauncher">
    <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.HOME" />
        <category android:name="android.intent.category.DEFAULT" />
        <category android:name="android.intent.category.LAUNCHER" />
    </intent-filter>
</activity>
```

`HOME` 讓系統開機或預設桌面列表找得到你，`DEFAULT` 則是按 Home 鍵或手勢上滑時會認得這個預設動作。

裝上去之後，進系統設定的預設主畫面就能切換。

很單純。

至於 `singleTask` 是我個人覺得一定不能省的。我早在 2015 年寫過一篇聊 home screen lifecycle 的舊筆記（文末有連結），桌面已經在前景顯示的時候，使用者又按一次 Home 鍵，實際走的是 `onPause -> onNewIntent -> onResume`。

沒設 `singleTask` 的話，按一次 Home 就可能再疊一層新的 Activity；有設之後，想做「按 Home 收起 AppDrawer」或「滑回桌面第一頁」，直接接 `onNewIntent()` 就乾淨很多。

## 讓系統桌布透出來，順便避開 enableEdgeToEdge 的位置坑

剛切完預設桌面，打開畫面大概會是全黑一塊，因為一般 Activity theme 自帶不透明背景。

要在 `themes.xml` 裡把桌布跟透明背景開起來：

```xml
<resources>
    <style name="Theme.SampleLauncher" parent="android:Theme.Material.NoActionBar">
        <item name="android:windowShowWallpaper">true</item>
        <item name="android:windowBackground">@android:color/transparent</item>
        <!-- Android 14 以下透明系統列；Android 15+ 改由 enableEdgeToEdge() 接管 -->
        <item name="android:statusBarColor">@android:color/transparent</item>
        <item name="android:navigationBarColor">@android:color/transparent</item>
    </style>
</resources>
```

這邊順手提醒一個蠻多入門教學會寫歪的地方。

`enableEdgeToEdge()` 一定要呼叫在 `onCreate()` 裡的 `setContent { ... }` **之前**，千萬別把它塞進 `setContent` 的 lambda 裡面，那東西是設定 window 屬性的，放進 Compose 作用域裡每重組一次就有多餘 side-effect 的風險。

另外 `statusBarColor` 跟 `navigationBarColor` 在 Android 15 以上已經棄用，實際上交給 `enableEdgeToEdge()` 去處理透明系統列就好。

## 查已安裝 App：別碰 QUERY_ALL_PACKAGES，也別卡在 Main Thread

從 Android 11 開始有 Package Visibility 過濾，沒先宣告的話，`queryIntentActivities` 查不到別家的 app。

蠻多人直覺會跑去加 `QUERY_ALL_PACKAGES`，不過 Google Play 審查那邊超麻煩。其實只要寫一個 launcher，在 `AndroidManifest.xml` 加上對應的 `<queries>` 就能查到所有可啟動的 app：

```xml
<queries>
    <intent>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
    </intent>
</queries>
```

接下來是實務上差最多的地方。

很多玩具範例會在 `onCreate` 直接同步跑 `queryIntentActivities`、`loadLabel()` 跟 `loadIcon()`，手機只裝 20 個 app 可能沒感覺，等裝到上百個 app 時，每一個 label 跟 icon 都是跨行程的 Binder I/O，冷啟動直接卡給你看，連第一幀都會明顯拖慢。

另外兩個點我一定會一起改。

第一是如果只畫靜態 app icon，其實沒必要額外多拉 `accompanist-drawablepainter`（`rememberDrawablePainter`）這個相依套件（要播動畫 drawable 再考慮它）。直接在 `Dispatchers.IO` 把 `Drawable` 用 `androidx.core.graphics.drawable.toBitmap(iconPx, iconPx).asImageBitmap()` 轉成 `ImageBitmap`，丟回 Compose 就是零額外套件、也不會在捲動當下重複 decode。

第二是資料模型要存 `ComponentName(packageName, activityName)`，不要只存 `packageName`。

因為同一個 package 偶爾會宣告多個 `LAUNCHER` 入口（像是某些工具類 app 或測試分身），只靠 `getLaunchIntentForPackage(packageName)` 永遠只開得到同一個入口，還會漏掉其他圖示；所以直接存 `ComponentName` 配顯式 `Intent` 搭配 `FLAG_ACTIVITY_NEW_TASK` 跟 `FLAG_ACTIVITY_RESET_TASK_IF_NEEDED` 才開得準，點下去也不會每次都把別人的 app 疊進自己的桌面 task 裡：

```kotlin
data class AppEntry(
    val displayName: String,
    val componentName: ComponentName,
    val icon: ImageBitmap,
)

suspend fun loadInstalledApps(
    context: Context,
    iconSizePx: Int,
): List<AppEntry> = withContext(Dispatchers.IO) {
    val pm = context.packageManager
    val queryIntent = Intent(Intent.ACTION_MAIN, null)
        .addCategory(Intent.CATEGORY_LAUNCHER)

    val resolved = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        pm.queryIntentActivities(queryIntent, PackageManager.ResolveInfoFlags.of(0L))
    } else {
        @Suppress("DEPRECATION")
        pm.queryIntentActivities(queryIntent, 0)
    }

    resolved
        .asSequence()
        .filter { it.activityInfo.packageName != context.packageName }
        .map { info ->
            val component = ComponentName(
                info.activityInfo.packageName,
                info.activityInfo.name,
            )
            AppEntry(
                displayName = info.loadLabel(pm).toString(),
                componentName = component,
                icon = info.activityInfo.loadIcon(pm)
                    .toBitmap(width = iconSizePx, height = iconSizePx)
                    .asImageBitmap(),
            )
        }
        .sortedBy { it.displayName.lowercase(Locale.getDefault()) }
        .toList()
}

fun launchApp(context: Context, app: AppEntry): Result<Unit> = runCatching {
    val intent = Intent(Intent.ACTION_MAIN).apply {
        addCategory(Intent.CATEGORY_LAUNCHER)
        component = app.componentName
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED
    }
    context.startActivity(intent)
}
```

點 icon 開 app 時用 `runCatching` 包起來也不是寫爽的，使用者剛解除安裝還沒刷清單就按下去，直接噴 `ActivityNotFoundException` 把整個桌面炸掉就超糗。

(如果要做 Work Profile 工作設定檔或即時監聽 app 安裝／移除，API 21+ 其實有現成的 `LauncherApps` 可以取代 `PackageManager`，`getActivityList`、`startMainActivity` 跟 `registerCallback` 一整套都有，只是這篇先收在最小實戰範圍就不展開了。)

## Compose AppDrawer：補上 contentType 跟穩定 key

UI 端其實最簡單，就是一個 4 欄的 `LazyVerticalGrid` 搭 `WindowInsets.systemBars.asPaddingValues()`，讓上下排 icon 自動閃開狀態列跟導覽列。

只是寫在 `MainActivity` 裡記得用 `produceState` 切背景載入，`key` 直接用 `componentName.flattenToShortString()`（比拼 `"${pkg}.${displayName}"` 更不會撞名，同 package 多入口也安全），順便補上 `contentType = { "app_icon" }` 讓滑動回收能重用 composition slot：

```kotlin
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 必須放在 setContent 之前
        enableEdgeToEdge()

        setContent {
            val context = LocalContext.current
            val appContext = context.applicationContext
            val iconPx = with(LocalDensity.current) { 48.dp.roundToPx() }
            val apps by produceState(initialValue = emptyList<AppEntry>(), appContext, iconPx) {
                value = loadInstalledApps(appContext, iconPx)
            }

            AppDrawer(
                apps = apps,
                onAppClick = { app ->
                    launchApp(context, app).onFailure {
                        // 提示使用者 app 可能已移除或無法開啟，順便重整清單
                    }
                },
            )
        }
    }
}

private const val APP_DRAWER_COLUMNS = 4

@Composable
fun AppDrawer(
    apps: List<AppEntry>,
    onAppClick: (AppEntry) -> Unit,
    modifier: Modifier = Modifier,
) {
    LazyVerticalGrid(
        columns = GridCells.Fixed(APP_DRAWER_COLUMNS),
        contentPadding = WindowInsets.systemBars.asPaddingValues(),
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier.fillMaxSize(),
    ) {
        items(
            items = apps,
            key = { app -> app.componentName.flattenToShortString() },
            contentType = { "app_icon" },
        ) { app ->
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.clickable { onAppClick(app) },
            ) {
                Image(
                    bitmap = app.icon,
                    contentDescription = app.displayName,
                    modifier = Modifier
                        .size(48.dp)
                        .clip(CircleShape),
                )
                Text(
                    text = app.displayName,
                    style = MaterialTheme.typography.titleSmall,
                    overflow = TextOverflow.Ellipsis,
                    maxLines = 1,
                    color = Color.White,
                )
            }
        }
    }
}
```

到這邊，一個能透出桌布、不卡冷啟動、按 Home 鍵行為正確、也不會莫名其妙炸 `ActivityNotFoundException` 的極簡 Compose Launcher 就算能日常使用了。

剩下那些上滑開抽屜、Dock、長按跳 app info 或解除安裝，都是把一般 UI 功能往這顆骨架上疊而已。

其實沒那麼難。

## 參考資料

- [Building A Custom Android Launcher (Android Essence)](https://androidessence.com/building-custom-launcher/)
- [Android home screen life cycle.](https://boochlin.com/?p=75)
- [Package visibility filtering on Android (Android Developers)](https://developer.android.com/training/package-visibility)
