# Compose 拔掉 Material 自己蓋 Design System：Stylesheet、StateColors 跟透明按鈕閃黑坑

剛把 [Funny Vote](https://boochlin.com/?p=1299) 搬上 Material 3 的時候，表面看起來蠻省事的。

打開 `Color.kt` 就覺得怪怪的。

`ColorScheme` 根本裝不下業務語意，像 `Option1Background`、`Option2Text`、`ProgressBarChampion`、`DividerColor` 這些顏色，最後還是散成一堆頂層常數，畫面層東拿一個、西寫一個。

如果想走自己的品牌視覺，或是上 Compose Multiplatform 跑 iOS 跟 Desktop，更煩。

你會花一堆時間跟 Material 預設的圓角、ripple、浮動 label 打架，改完一個又冒出另一個。

乾脆直接拔掉算了。

在 `build.gradle.kts` 拿掉 `material` 跟 `material3`，底層只留 `androidx.compose.foundation` 跟 `androidx.compose.ui`。

## 四層切開就好，別全部塞一起

我自己看下來，拔掉 Material 之後最順的結構大概分成四層。

![Compose 無 Material 四層架構與透明按鈕閃黑對照](../../assets/images/compose_no_material_architecture_diagram.webp)

最底層是 primitives，放原始色階、spacing 跟 corner radius；色階通常從 50 拉到 950，訂好同一套規則，比如基準 500、hover 600、pressed 700、disabled 100，之後換主色整條規則就能一起跟著走，不用一個一個元件手動改。

省事很多。

第二層是 semantic tokens，畫面層絕對不要直接拿 `blue500` 或自己寫死 `16.sp`，只能拿有語意的 token。

第三層只用一個 `staticCompositionLocalOf` 往下傳單一 `Stylesheet`，懶得像 Material 那樣拆一堆 `CompositionLocal`。

各元件的 style 放進 lazy map，有畫面真的用到的時候才建，沒用到的先放著。

header style 這種複合元件可以直接塞 `ButtonStyle`，按壓回饋就跟著長一樣；某頁真要改長相就包一層擴充 `Stylesheet`，別在畫面 code 裡偷塞 hex 色碼。

呼叫端長這樣。

```kotlin
AppButton(
    text = "Save",
    style = AppTheme.stylesheet.buttonStyle(ButtonType.Primary),
    onClick = onSave,
)
```

少一直複製貼上 padding、圓角跟按壓那幾行。

## 互動狀態跟最陰險的透明按鈕閃黑坑

Material 拿掉之後預設 ripple 就不見了，所以我直接拿 `MutableInteractionSource` 配自己寫的 `StateColors`，拉個 150ms 淡入淡出。

button 有時候會同時 `selected`、`hovered`、`error` 甚至 `disabled`。

寫巢狀 `if/else` 寫到後面連自己都搞混誰蓋誰，不如把狀態塞進單一 `Int` 的 bit flag，再配一張有序規則表決定優先權，查色的時候從上往下掃過去。

再來是一個看起來超小、但沒踩過真的會傻眼的 bug。

平常無底色的 ghost button，按下時背景要從「沒有顏色」淡入成淺底色。

直覺都會把靜止色寫成 `Color.Transparent` 丟給 `animateColorAsState`。

結果按下去的中間，按鈕會閃一下髒灰色。

原因其實很白痴。`Color.Transparent` 在 RGB 裡本質就是 `rgba(0, 0, 0, 0)`，也就是透明的黑色。插值的時候紅綠藍三個通道會從黑一路往上爬，中途當然就變灰黑了。

解法是用 `Color.Unspecified` 代表真正的「無底色」，動畫層記住上一次有效的色值，只讓 alpha 從 0 淡入到目標值。

這裡還要小心一個雷：`Color.Unspecified` 的色彩空間是 `ColorSpaces.Unspecified`（`ui-graphics` 裡的 `internal` 定義，如 `1.9.0`），直接對它呼叫 `.copy(alpha = 0f)` 會出事，所以一定要先檢查 `isSpecified`。

而且如果一開始是無底色狀態、第一次按下去才切進實色，用 `animateColorAsState` 配 `Color.Transparent` 退回值還是會在首發那一下閃灰黑，改用 `Animatable` 在首次淡入前先 `snapTo(target.copy(alpha = 0f))` 就徹底乾淨了。

```kotlin
@Immutable
data class StateColors(
    val default: Color,
    val pressed: Color,
    val disabled: Color = Color.Unspecified,
)

private class ColorFadeState(initial: Color) {
    var lastSpecified: Color = if (initial.isSpecified) initial else Color.Unspecified
    var isVisible: Boolean = initial.isSpecified
}

@Composable
fun rememberAnimatedStateColor(
    target: Color,
    durationMillis: Int = 150,
): Color {
    // 使用 Animatable 避開首次從 Color.Transparent (rgba(0,0,0,0)) 插值閃黑
    val initial = if (target.isSpecified) target else Color.Transparent
    val animatable = remember { Animatable(initial) }
    val fadeState = remember { ColorFadeState(target) }

    LaunchedEffect(target, durationMillis) {
        if (target.isSpecified) {
            if (!fadeState.isVisible) {
                animatable.snapTo(target.copy(alpha = 0f))
            }
            fadeState.lastSpecified = target
            fadeState.isVisible = true
            animatable.animateTo(target, tween(durationMillis = durationMillis))
        } else {
            val prev = fadeState.lastSpecified
            if (prev.isSpecified) {
                animatable.animateTo(prev.copy(alpha = 0f), tween(durationMillis = durationMillis))
            } else {
                animatable.snapTo(Color.Transparent)
            }
            fadeState.isVisible = false
        }
    }
    return animatable.value
}
```

這種小坑不親手刻過一次，真的想不到。

## 用 Foundation 重刻元件，順手把無障礙收進來

底層文字改成包 `BasicText`，輸入框用 `BasicTextField` 搭自訂 decorator，邊框、label、caption 跟前後 accessory 通通吃 `Stylesheet`。

老實說，剛開始自己補 `semantics` 跟最小點擊區域真的蠻煩的。

很現實。

但這些東西鎖進共用元件之後，好處蠻明顯的，畫面層再也沒有人會自己拿 `Box` 疊 clickable 然後忘記無障礙，像 checkbox、radio、switch 會自動報讀 role 跟目前狀態，disabled 的按鈕自動不接點擊事件，沒有 description 的裝飾性 icon 自動被跳過，輸入框錯誤訊息掛進 `liveRegion` 一冒出來就會立刻唸出來。

字型全部走 `sp`，方向性 icon 在 RTL 會自動左右翻轉，系統開 Reduce Motion 時動畫也會跟著收斂。

我自己覺得這才是自己養元件庫最賺的地方，不是為了省那幾 KB 的 lib 體積。

## AI 寫畫面時，限制越少反而越容易亂飄

現在平常多少會叫 AI coding agent 幫忙刻 UI。

如果給它的是一堆參數開超寬的 Material 元件，它很愛每個畫面自己發明 padding、亂湊色碼，還順便漏掉無障礙屬性。

反過來，把 API 收窄成單一 `Stylesheet` 加上封閉的元件變體，AI 沒空間亂猜，第一次生出來的畫面就比較容易對齊設計規格。

(某種程度上跟以前帶新人差不多，護欄給清楚比事後狂改 code 省力多了。)

## 什麼時候不要自己蓋

其實不用硬寫。

講白了，短期 MVP 或內部工具直接套 Material 3 還是快很多，畢竟自己刻 `BasicTextField` decorator、狀態優先序跟無障礙都是實打實的前期成本。

但如果產品打算養長期的品牌視覺、要走 KMP 跨 iOS 不想看起來像裝了 Android 外觀，或是想把規格鎖死給團隊跟 AI 共用，把 Material 拔掉的投資其實蠻划算。

至少之後打開 `Theme.kt`，不會再覺得每個元件都在跟框架拔河。

## 參考資料

- [Building a Compose design system without Material (ProAndroidDev)](https://proandroiddev.com/building-a-compose-design-system-without-material-97315625ca60)
- [Funny Vote 改版雜記（六）：手癢把十年前的畫面照抄搬進 Material 3](https://boochlin.com/?p=1299)
