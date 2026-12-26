# Compose 120Hz 只有 8.3ms：別讓 AI 亂灑 @Immutable，先抓 backwards write

> 原文網址：https://boochlin.com/?p=1728
> 發布日期：2026-12-27
> 文章編號：1728

![8.3ms or Jank — Compose Performance Skill Cover](../../assets/images/compose_perf_skill_cover.webp)

跑在 120Hz 的 Android 手機上，每一幀大概只有 8.3ms 可以畫。

沒啥談判空間。

只要某個畫面卡了一幀，使用者滑起來當場就有感。

現在大家寫 UI 很常順手叫 AI coding agent 幫忙 review 或重構 Compose code，但我自己實測下來，沒餵過最新規範的 agent 幾乎都會踩進一樣的三個坑。

第一個最常見，它還在背過時的 Compose 建議。你叫它優化某個畫面，它八成會開始把每個 data class 都灑滿 `@Immutable`，或是叫你把每個 List 都包成 `ImmutableList`。不過現代 Compose 已經預設啟用 Strong Skipping Mode，這種改法多半只是白忙一場，某些時候甚至還會把效能拖慢。

第二是它會挑阻力最小的路徑走，產出「能 compile 但不是最優」的 code。

第三是它太早停手。很多 agent 在一個檔案裡抓到第一個顯眼的問題、改完、看到 build 變綠就拍拍屁股閃人，底下還躺著兩三個會拖垮 FPS 的瓶頸完全沒動到。

很虧。

## 先把官方 Compose 效能檢查規則塞進專案

想讓 agent 少寫點垃圾重構，最快的方法就是先裝 Android CLI（`goo.gle/android-cli`），再把官方維護的 `jetpack-compose-performance` skill 掛進專案目錄裡。

```bash
# 加進目前專案的 workspace
$ android skills add jetpack-compose-performance

# 或先看完整官方 Android developer skills 清單
$ android skills list
```

裝好之後 agent 在動到 Compose UI 時就會自動去讀這裡面的規則，要叫它全盤體檢也可以直接這樣下：

```text
Audit this app for Compose performance issues, and explain each finding with a before and after fix.
```

這份 skill 有個讓我蠻買單的設計：它在看任何一個 `@Composable` 之前，會先逼 agent 檢查最上層的大前提，也就是你有沒有在跑 Release build、R8 有沒有開、關鍵流程有沒有配好 Baseline Profiles。

(畢竟拿 debug build 在那邊調半天，很多時候根本在調空氣。)

大前提過關之後，它才會照著七個面向逐一掃過去：

- State、snapshots 與 stability
- Layouts 與 measurement
- Lazy layouts
- Animations 與 transitions
- Effects 與 lifecycle
- Graphics 與 custom drawing
- Custom modifiers

## Androidify 抓出來的三個真坑：backwards write 跟提早讀取

拿來掃開源範例專案 Androidify，結果還蠻有意思的。

Androidify 本身已經算是按照現代 Compose 慣例寫出來的範本，該開的 R8、Baseline Profiles 跟 `Modifier.Node` custom modifiers 都沒少，照樣被挖出三個實打實的掉幀陷阱。

![Jetpack Compose 三階段渲染與 Backwards Write / Draw-phase 延遲讀取對照圖](../../assets/images/compose_perf_three_phases_diagram.webp)

### 1. DancingBotHeadlineText：同一幀內的 backwards write 與 1-frame 閃跳

首頁的 `DancingBotHeadlineText` 會顯示一段自動縮放字級的標題，文字裡面還內嵌了一隻會動的 Android 小機器人。

原本的寫法用了一個 `mutableStateOf(220.sp)` 來存 `placeHolderSize`，在 Composition 階段先把它讀出來塞給 `Placeholder(...)`，接著又在 `BasicText` 的 `onTextLayout` callback 裡重新寫回這個 state。

```kotlin
// Before: reads placeHolderSize in Composition, then writes to it in Layout
var placeHolderSize by remember {
    mutableStateOf(220.sp)
}
val inlineContent = mapOf(
    animatedBot to InlineTextContent(
        Placeholder(
            width = placeHolderSize,          // 1. Read during Composition
            height = placeHolderSize,
            placeholderVerticalAlign = PlaceholderVerticalAlign.TextCenter,
        ),
    ) {
        DancingBot(...)
    },
)

BasicText(
    text = text,
    style = MaterialTheme.typography.titleLarge,
    autoSize = TextAutoSize.StepBased(maxFontSize = 220.sp),
    maxLines = 5,
    onTextLayout = { result ->
        // 2. Written in Layout -> invalidates Composition and forces another pass!
        placeHolderSize = result.layoutInput.style.fontSize * 3.5f
    },
    inlineContent = inlineContent,
)
```

這段 code 肉眼看超無害，我自己第一眼也差點放過它。

問題在於 `onTextLayout` 是跑在 Layout 階段。你在同一幀裡把「Composition 已經讀過的 state」又從 Layout 寫回去，就是典型的 backwards write。只要容器尺寸一變，Compose 在第一幀會先拿舊的機器人尺寸（`232dp` 而不是正確的 `180dp`）畫出來，導致機器人短暫蓋到旁邊的字，然後才被迫多跑一次 recomposition，硬是在第二幀閃跳回正確大小。

解法（Androidify PR #220）超乾淨：把 `MutableState` 跟 `onTextLayout` 整組刪掉，改用會隨字型上下文縮放的 `3.5.em`。

```kotlin
// After: contextual em sizing resolves during text layout with zero extra state
val inlineContent = mapOf(
    animatedBot to InlineTextContent(
        Placeholder(
            width = 3.5.em,
            height = 3.5.em,
            placeholderVerticalAlign = PlaceholderVerticalAlign.TextCenter,
        ),
    ) {
        DancingBot(...)
    },
)

BasicText(
    text = text,
    style = MaterialTheme.typography.titleLarge,
    autoSize = TextAutoSize.StepBased(maxFontSize = 220.sp),
    maxLines = 5,
    inlineContent = inlineContent,
)
```

Compose 在文字排版階段本來就會自己拿 auto-size 後的 font size 去解出 `em`，多餘的 state 跟重組迴圈直接歸零。

第一幀就對。

### 2. ColorSplashTransition：把動畫尺寸延遲到 Draw 階段才讀

畫面切換時有一個靠 `Animatable` 撐開全螢幕的圓形色塊轉場動畫。

改之前它在 composable body 直接把 `sizeAnimation.value` 讀出來交給 `Modifier.size(currentSize)`。

```kotlin
// Before: reads sizeAnimation.value during Composition -> recomposes & re-measures every frame
val currentSize = sizeAnimation.value
Box(
    modifier = Modifier
        .size(currentSize)
        .drawBehind {
            translate(startPoint.x.toFloat(), startPoint.y.toFloat()) {
                translate(-size.width / 2f, -size.height / 2f) {
                    drawCircle(
                        color = color,
                        radius = currentSize.width.value,
                    )
                }
            }
        },
)
```

為了畫一個越變越大的圓，結果每一幀動畫都在逼 Compose 重跑 Composition、Layout 跟 Drawing 三個階段。

PR #226 的修法就是 Draw-phase deferral：外層 `Box` 直接固定 `Modifier.fillMaxSize()`，把 `sizeAnimation.value` 移進 `drawBehind` 裡才讀。

```kotlin
// After: keeps a stable size and reads sizeAnimation.value inside drawBehind
Box(
    modifier = Modifier
        .fillMaxSize()
        .drawBehind {
            drawCircle(
                color = color,
                radius = sizeAnimation.value.width.value,
                center = Offset(startPoint.x.toFloat(), startPoint.y.toFloat()),
            )
        },
)
```

只重畫圓。

Composition 跟 Layout 直接跳過。

### 3. ImageRenderer：別再用 by 接動畫再丟進 Modifier.rotate

第三個坑在很多 Compose App 都看得到，就是在結果頁切換樣式時讓機器人平滑旋轉那段。

原本是用 Kotlin 的 `by` delegate 接住 `animateFloatAsState(...)`，再直接傳給 `Modifier.rotate(...)`。

```kotlin
// Before: `by` unwraps the animated float in Composition for Modifier.rotate
val rotationAnimation by animateFloatAsState(
    targetValue = exportImageCanvas.imageRotation,
    label = "rotation",
    animationSpec = MaterialTheme.motionScheme.slowEffectsSpec(),
)

Box(
    modifier = Modifier
        .fillMaxSize()
        .layout { ... }
        .then(safeAnimateBounds)
        .rotate(rotationAnimation),
)
```

因為 `Modifier.rotate(Float)` 吃的是純 `Float` 不是 lambda，用 `by` 拆包等於強迫在 Composition 讀取動畫值，整個容器每一幀都在 recompose。

PR #227 改成保留 `State<Float>` 物件本身，再進 `Modifier.graphicsLayer { }` 裡面讀 `.value`：

```kotlin
// After: holds State<Float> and reads .value inside graphicsLayer { }
val rotationAnimation = animateFloatAsState(
    targetValue = exportImageCanvas.imageRotation,
    label = "rotation",
    animationSpec = MaterialTheme.motionScheme.slowEffectsSpec(),
)

Box(
    modifier = Modifier
        .fillMaxSize()
        .layout { ... }
        .then(safeAnimateBounds)
        .graphicsLayer { rotationZ = rotationAnimation.value },
)
```

改完之後 Compose 會在 Draw 階段直接更新 graphics layer 上的 `rotationZ`。

零重組。

對我來說，這輪掃描還有個同樣重要的地方是「它知道啥不要動」。Androidify 原本用的 `Modifier.Node` 跟幾個結構乾淨的小 helper class 完全沒被亂動，也沒有被硬塞一堆沒意義的 `@Immutable`。

## Google Photos 跟 Google Health 實戰抓出來的問題

只看小範例還不準，實際上該 skill 在公開前也先在 Google Photos 跟 Google Health 的正式 codebase 跑過。

Google Photos 這邊是掛進日常 Compose code review 流程，專抓那種在 diff 裡看起來很合理、實際上卻會出事的寫法。像下面這段用來決定 sheet 能不能捲動的條件，就是一個極隱晦的 backwards write：

```kotlin
// Before: scrollState.maxValue is computed during Layout.
// Reading it during Composition creates a Composition Read -> Layout Write backwards write.
val scrollState = rememberScrollState()
Column(
    modifier = Modifier.verticalScroll(
        state = scrollState,
        enabled = scrollState.maxValue > 0,
    )
)

// After: verticalScroll already no-ops cleanly when content fits on screen
val scrollState = rememberScrollState()
Column(
    modifier = Modifier.verticalScroll(state = scrollState)
)
```

`scrollState.maxValue` 是在 Layout 階段才算得出來的值，寫進 `enabled` 等於叫 Composition 先偷看 Layout 的結果；其實 `verticalScroll(state = scrollState)` 在內容塞得進螢幕時本來就會自己 no-op，根本不用多此一舉。

同一批 review 還抓到幾個很實際的毛病：把 `collectAsStateWithLifecycle()` 掛在畫面根節點，導致底下一個小元件更新就拖著整頁重組（拉回實際顯示該 state 的子 composable 就好）、Lazy list 漏寫 key 跟 `contentType`，還有把物件配置塞在 `drawBehind` 裡面每幀瘋狂 new。

Google Health 的做法更狠，直接拿去把整套 mobile design system 全面掃過一次。

個人覺得掃共用 design system 是最划算的投資，因為裡面每個元件都會被塞進無數個畫面和捲動清單，只要修掉一個元件，整個 App 都會跟著省電。

那一掃就揪出一個共用骨架屏元件 `SkeletonContainer`：不管畫面上到底有沒有人在載入資料，`rememberInfiniteTransition` 都在背景每幀狂轉，同時還用 `onGloballyPositioned` 把座標寫回 snapshot state。

```kotlin
// Before: infinite shimmer ticks every frame even when nothing is loading,
// and onGloballyPositioned writes layout coordinates back into snapshot state.
@Composable
fun SkeletonContainer(content: @Composable () -> Unit) {
    val transition = rememberInfiniteTransition(label = "shimmer")
    val progress = transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(1200, easing = LinearEasing)),
        label = "shimmerProgress",
    )
    var containerPos by remember { mutableStateOf(Offset.Zero) }

    Box(Modifier.onGloballyPositioned { containerPos = it.positionInRoot() }) {
        // Provide progress & containerPos to descendants
        content()
    }
}

// After: only run the infinite transition while active placeholders exist,
// and capture LayoutCoordinates with onPlaced to read on demand during Draw.
@Composable
fun SkeletonContainer(
    state: SkeletonLoaderState,
    content: @Composable () -> Unit,
) {
    val transition = rememberInfiniteTransition(label = "shimmer")
    val progress: State<Float> = if (state.hasActiveLoadingConsumers) {
        transition.animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(tween(1200, easing = LinearEasing)),
            label = "shimmerProgress",
        )
    } else {
        ZeroProgress // static State<Float> returning 0f -> zero idle VSYNC wakeups
    }

    Box(Modifier.onPlaced { state.containerCoordinates = it }) {
        // Child draw modifiers read containerCoordinates?.positionInRoot() in Draw
        content()
    }
}
```

修完之後在 Pixel Fold 的 Release build 上面用 Perfetto 實測，數據差超多：

- 閒置時的無效動畫幀 100% 歸零，5 秒閒置的 main-thread CPU 時間從 `1,370 ms` 砍到剩 `3 ms`
- 一段 8 秒的導覽流程，main-thread CPU 時間少了 `42.5%`（直接省下超過一秒的 CPU 時間）
- `ListItem` 的 composition 速度快了 `1.7x`

更賺的是還順手修掉一個圖表 UI 的陳年 bug。

原本圖表在轉場時因為在 Composition 階段讀了動畫進度，每一幀都在重建選取目標清單，連帶把 `pointerInput` 重啟，結果使用者長按圖表到一半手勢就會被靜音取消。把讀取延遲到 `drawBehind`，再配合 `Path.rewind()` 重複利用 `Path` 實例，掉幀跟長按斷掉的問題就一起沒了。

## 靜態檢查只是初篩，最後還是要進 Release 實機量

我自己的底線很清楚：AI 靜態掃描就是一個幫你做第一輪初篩的同事，絕不可能取代實機 profiling。

會不會掉幀，還是取決於真實資料量、裝置硬體、圖片解碼跟執行期行為。

每次 agent 改完 diff，我還是會自己從頭核對一次動畫狀態跟 edge case 的行為有沒有跑掉；如果是那種十天半個月才點進去一次的冷門畫面，為了省幾微秒把 code 改到沒人看得懂，我自己會直接跳過不修。

改到核心熱路徑的話，最後一定要切 Release build 上實機驗證：用 Layout Inspector 看 recomposition 次數、搭配 profiler skill 與指令或 Perfetto trace 抓幀時間，關鍵流程再補上 Jetpack Macrobenchmark 鎖住基準線。

(至於那些沒事就想幫每個 model 加上 `@Immutable` 的 agent 建議，看過直接按 reject 就好。)

## 參考資料

- [Catching Jetpack Compose performance gotchas with your AI coding agent (Android Developers Blog)](https://developer.android.com/blog/posts/jetpack-compose-performance-skill-ai-agent)
- [Android Developer Skills Repository (GitHub)](https://github.com/android/skills)
