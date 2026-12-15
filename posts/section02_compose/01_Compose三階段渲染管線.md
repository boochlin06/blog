# Compose 三階段渲染管線：從單趟測量到 Intrinsic Measurements 尺寸查詢

> 原文網址：https://boochlin.com/?p=650
> 發布日期：2025-10-14
> 文章編號：650

---

![](https://boochlin.com/wp-content/uploads/2026/09/post_650_featured_opt-300x300.webp)

之前看 compose 效能文件順手記一下它的渲染流程跟 `Intrinsic Measurements`。以前剛寫 compose 的時候其實也沒管底層怎麼跑，反正畫面有出來就好(應該不少人也是這樣)，後來遇到滑動會卡、分隔線高度又對不齊，才回頭翻這幾個階段到底在幹嘛。

簡單來說 compose 畫畫面會照順序走過 composition、layout 跟 drawing 三關。進到 composition 時會跑 `@Composable` 函式在記憶體裡建出一棵 `UiNode` 樹(底層節點就是 `LayoutNode`)，之後 state 變了就只重組有動到的節點，這一步不管尺寸跟座標。

接著進 layout 會拆成 measure 跟 place 兩步，父元件先往下傳 `Constraints`，子元件算完回報 `Size`，然後父元件才把子元件擺到對應的 `(x, y)` 座標；最後 drawing 把排好的樹走一遍轉成 gpu 繪圖指令丟到螢幕上。

分開這三步很省事。

後面動到可以跳過前面。我自己寫滑動跟位移效果的時候最有感，如果元件只是換位置、裡面的東西完全沒變，其實根本不用重跑組合階段，重跑版面配置跟繪製就夠了，差別只在你在哪個階段把 state 讀出來。如果直接把一直跳的 scroll 數值寫在 composable 本體，每動 1px 整個函式就跟著重組一次。

改用 lambda 版本的 modifier 把讀取往後延就好多了。

寫法大概像下面這樣

```kotlin
@Composable
fun MovingBox(scrollState: ScrollState) {
    Box(
        modifier = Modifier
            .offset {
                // 延到 Layout/Place 階段才讀 state，跳過 Composition
                IntOffset(x = 0, y = scrollState.value)
            }
            .drawBehind {
                // 連 Layout 都跳過，只在 Draw 階段讀 state 重畫
                val bg = if (scrollState.value > 100) Color.Green else Color.Red
                drawRect(color = bg)
            }
            .size(80.dp)
    )
}
```

我自己現在寫動畫幾乎都往 `offset { }` 或 `drawBehind` 裡塞，能少重組一次是一次。

順帶一提，畫面單純只是改色用 `drawBehind` 連排版都省掉。

## Intrinsic Measurements 到底在解啥

compose 的版面配置預設走單趟(single-pass)測量，意思是同一幀裡面每個子元件只能被 `measure()` 一次，這樣時間複雜度可以壓在線性，不會像以前 xml 巢狀 `RelativeLayout` 量到爆炸。

不過單趟測量碰到一種狀況會卡住，當父元件自己的大小反過來要看子元件內容有多大的時候，父元件在還沒量過子元件之前根本給不出約束。平常寫左右兩欄文字中間夾一條分隔線最常撞到這題，`Row` 裡放兩段 `Text` 跟一條 `VerticalDivider`，分隔線想跟著比較高的那段文字撐滿高度，但 `Row` 本身沒寫死高度，照單趟規則走下去兩邊直接卡住。

compose 就是用 Intrinsic Measurements 處理這件事，說穿了是在正式測量前多加一段預先查詢。第一步叫 Query Pass，父元件先向子元件打聽它的固有尺寸(`minIntrinsicWidth`、`maxIntrinsicWidth`、`minIntrinsicHeight`、`maxIntrinsicHeight`)，確認內容理想上大概需要多大；第二步才跑 Final Pass，父元件決定好自身寬高之後，再照原本的單趟流程把測量跟放置跑完。

下面這段 `Row` 搭垂直分隔線是最常見的用法

```kotlin
@Composable
fun TwoColumnRow(leftText: String, rightText: String) {
    Row(modifier = Modifier.height(IntrinsicSize.Min)) {
        Text(
            text = leftText,
            modifier = Modifier
                .weight(1f)
                .padding(8.dp)
        )
        VerticalDivider(
            modifier = Modifier
                .fillMaxHeight()
                .width(1.dp)
        )
        Text(
            text = rightText,
            modifier = Modifier
                .weight(1f)
                .padding(8.dp)
        )
    }
}
```

一開始看文件覺得 Intrinsic Measurements 聽起來很潮，後來越想越眼熟，這骨子裡不就是我們當年寫傳統 android view 一直在解的那個老問題嗎。想當年為了讓自訂 view 支援 `wrap_content`，每次都在 `onMeasure` 裡面跟 `MeasureSpec` 硬拚，用位元運算拆 `AT_MOST` 跟 `EXACTLY`，寫一堆 `if-else` 再去呼叫 `setMeasuredDimension()`(少算一個條件畫面直接蒸發)。現在 compose 把這段全包掉了，父元件不用自己下場硬算，改成先問一句「你理想寬高是多少」，子元件回一個 `Int` 就搞定。

問題還是那個問題，解法也還是兩趟測量。

以前是自己當施工隊長下場硬刻，現在改成回報數字讓框架接手，寫起來確實輕鬆很多。像 `wrapContentSize` 這類常見的 modifier 背後走的就是這套機制，只是這種兩趟(two-pass)測量的成本肯定比單趟高，個人習慣只有遇到分隔線對齊這種躲不掉的版面才會開，不會沒事全塞。

能用單趟就單趟。

## Measurable 跟 IntrinsicMeasurable

如果自己寫過 `Modifier.layout` 或自訂 layout，會看到傳進來的那個 `measurable` 物件同時扛了兩個介面。第一個是 `Measurable`，裡面的 `measure()` 是最終命令，父元件拿它來正式下約束並拿到 `Placeable`，走的是正規單向流程(同一幀叫兩次直接噴 exception)；另一個是 `IntrinsicMeasurable`，提供 `minIntrinsicWidth`、`maxIntrinsicWidth`、`minIntrinsicHeight`、`maxIntrinsicHeight` 回應預先諮詢，單純回個 `Int`，不會真的產出 `Placeable`。

平常寫業務 code 不太需要自己實作介面。

直接用官方那四個 `IntrinsicSize` modifier 就夠了，這邊留個對照免得以後又忘記。

`Modifier.width(IntrinsicSize.Min)` 是查正常顯示內容最少要多寬，`Modifier.width(IntrinsicSize.Max)` 是查內容完全展開要多寬，高度的 `Modifier.height(IntrinsicSize.Min)` 跟 `Modifier.height(IntrinsicSize.Max)` 邏輯一模一樣。

實務上就記兩件事，會一直變的 state 盡量往 `offset { }` 或 `drawBehind` 裡放，父子尺寸互卡再開 `IntrinsicSize`。

大概這樣。
