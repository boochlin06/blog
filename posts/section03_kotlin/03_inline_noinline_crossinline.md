# inline, noinline, crossinline：存在即合理

> 原文網址：https://boochlin.com/?p=655
> 發布日期：2025-10-14
> 文章編號：655

---

![](https://boochlin.com/wp-content/uploads/2026/09/post_655_featured_opt-300x300.webp)

以前剛寫 kotlin 的時候看到 `inline`、`noinline`、`crossinline` 這三個長很像的 keyword 其實都沒想太多，android studio 跳紅字叫我補哪個就按 alt+enter 補上去，反正能 build 過就好(現在回頭想也是蠻隨便的)。不過老樣子，存在即合理，語言會多設計這幾個 keyword 出來，肯定是實務上有卡到某些限制。

個人覺得 kotlin 的高階函式搭 lambda 寫起來確實很爽，可以少寫以前 java 那種落落長的 anonymous interface，只是骨子裡每寫一段 lambda，compiler 編譯完在底層還是會去 new 一個 anonymous class 物件出來。這件事在一般 button 點擊上面根本沒差，但如果寫在 `RecyclerView` 的 `onBindViewHolder` 裡面，或者是每秒更新 60 次的動畫迴圈裡，短時間生出一堆用完即丟的短命 object，GC 就會一直跑出來回收，畫面滑起來偶爾卡一下大概就是這樣來的。

不想一直 new object 的話，最直接就是加 `inline`。

## inline：編譯期直接把 code 貼過去

用法也沒啥特別的，在 function 前面加上 `inline` 之後，compiler 就不會再去幫那個 lambda 建新物件，而是直接把這個 function 本身的 code 連同傳進去的 lambda 內容，像複製貼上一樣整段貼到呼叫它的地方。

大概像下面這樣

```kotlin
inline fun measureStep(tag: String, block: () -> Unit) {
    val start = System.nanoTime()
    block()
    Log.d(tag, "cost=${System.nanoTime() - start}ns")
}
```

沒有多建 object 也省掉一層 function 呼叫成本，代價就是編出來的 APK 體積跟 bytecode 會稍微肥一點(所以我自己只有帶 lambda 參數而且本體短短幾行的工具 function 才會加，不然到處貼上反而浪費空間)。

只是把 code 全部攤平之後，另外兩個副作用就跟著跑出來了。

## noinline：留住特定參數的物件型態

第一個遇到的問題是，當整個 function 被 `inline` 複製貼上攤平之後，原本傳進來的 lambda 已經被拆成零散的程式碼片段，不再是一個獨立的 object 了。這會導致你沒辦法把這個 lambda 存進變數，也沒辦法再把它當成參數繼續傳給其他需要物件的一般 function。

這時候在那個參數前面補上 `noinline` 就搞定了。

白話講就是跟 compiler 說這個 function 裡面的東西照常貼上，但唯獨放過標了 `noinline` 的這一個 lambda，讓它維持原本 object 的樣子方便後面繼續傳遞。

## crossinline：限制跨執行緒呼叫時的 non-local return

這一個是我當初看比較久才搞懂的地方

因為 `inline` 把程式碼直接貼進外層 function 裡，所以預設情況下，你在 lambda 裡面寫 `return` 是可以直接把『外層整個 function』給結束掉的(官方叫 non-local control / non-local return)。如果這個 lambda 在當下馬上就執行完，這樣寫其實蠻方便的。

但如果你沒有馬上執行它，而是把它丟進另一個執行環境(例如塞給 `Runnable` 或 `Handler` 延後跑)就會出事了，寫法如下

```kotlin
inline fun runOnUiDelayed(
    handler: Handler,
    crossinline action: () -> Unit
) {
    handler.postDelayed({
        action()
    }, 300L)
}
```

上面如果不加 `crossinline`，compiler 會直接擋下來不給過。想一下也合理，這就很像你派一個助手去隔壁部門辦事，結果他在隔壁部門按個按鈕，居然想把你本部門原本的整個流程直接 `return` 停掉(或是動到外層的 `break`、`continue`)，整個執行順序一定會亂掉，畢竟兩邊根本已經不在同一個呼叫堆疊上了。

所以 `crossinline` 比較像是跟這個 lambda 簽一份切結書。

意思是我還是想要 `inline` 攤平帶來的效能好處，但我跟 compiler 保證這個 lambda 裡面絕對不會亂用跳出外層 function 的 non-local `return`(真的要在裡面提早離開，就只能寫 `return@runOnUiDelayed` 退回自己這層)。

至於反編譯成 java 的細節，下面這兩篇整理得很完整

我這邊就懶得再重貼一輪了。

https://rengwuxian.com/kotlin-source-noinline-crossinline/

https://medium.com/evan-android-note/kotlin-%E7%9A%84-inline-noinline-crossline-function-8deceacc893d

另外如果想看 `inline` 用在型別包裝（`inline value class` 跟新一代多屬性 `value class`）的差異，也可以接著看 [Kotlin 2.5.0 的 Full Value Classes 筆記](https://boochlin.com/?p=1649)。
