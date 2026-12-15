# Kotlin 2.5.0 的 Full Value Classes：跟 data class 差在哪，Android 吃得到嗎

> 原文網址：https://boochlin.com/?p=1649
> 發布日期：2026-12-13
> 文章編號：1649

---

![Kotlin 2.5.0 Full Value Classes 封面圖：從傳統堆積物件包裝轉為扁平不可變值結構](https://boochlin.com/wp-content/uploads/2026/12/kotlin-2-5-value-classes-cover.webp)

前陣子看到 Kotlin 2.5.0 釋出，總算把大家等很久的 full value classes 塞進 Alpha 了，只是目前官方講明先別拿去上 production，自己用 side project 試試就好。以前寫 kotlin 想多包一層型別的時候，不是開 `data class` 多生一個物件，就是用 `@JvmInline value class`，偏偏以前那種只能放一個欄位，多加一個屬性 compiler 就不給過（寫起來老實說有點綁手綁腳）。

## 跟 data class 長幾乎一樣，但骨子裡瘦很多

宣告跟 `data class` 差不多，就是把 data 換成 `value`，主建構子裡塞幾個 `val`，像這樣：

```kotlin
import kotlin.math.sqrt

value class Point(val x: Double, val y: Double) {
    val length: Double
        get() = sqrt(x * x + y * y)
}

value class Rectangle(val from: Point, val to: Point) {
    init {
        require(from.x != to.x && from.y != to.y) { "This is a line!" }
    }
}
```

要注意外面不能再宣告帶 backing field 的屬性，要衍生欄位就寫像 `length` 這種計算完直接回傳的 getter，然後 compiler 幫它產的方法也砍得滿乾淨的，只留 `equals()`、`hashCode()` 跟 `toString()`。連 `copy()` 跟 `componentN()` 都沒給。

![Kotlin data class、Kotlin 2.5.0 value class 與 inline value class 記憶體結構與特性對照圖](https://boochlin.com/wp-content/uploads/2026/12/kotlin-2-5-value-vs-data-class-diagram.webp)

## 沒有 componentN 跟 copy 要怎麼寫

剛看到拿掉這兩個我其實也愣了一下，Compose 裡整天在拼不可變狀態，沒有 `copy()` 不是超難寫。

還好解構那塊已經有解法了。

Kotlin 2.5.0 把 name-based destructuring 的 only-syntax mode 正式穩下來，看屬性名字不是看位置，value class 預設直接走這套：

```kotlin
import kotlin.math.abs

value class Rectangle(val from: Point, val to: Point) {
    val area: Double
        get() {
            val (x, y) = from
            (val otherX = x, val otherY = y) = to
            return abs(x - otherX) * abs(y - otherY)
        }
}
```

老實說我覺得看名字比看位置安全太多了，以前 `data class` 兩個欄位順序一對調，後面解構直接默默拿錯值還不會跳紅字。

至於怎麼改單一欄位產新物件，官方在弄一個叫 copy properties 的新語法，想讓不可變物件更新起來跟直接改欄位差不多順，只是這版沒趕上，要等到 Kotlin 2.6.0 才出 Alpha。另外寫 lib 的人如果打算以後把舊 class 轉過去，2.5.20 會多一個 `@WillBecomeValue` 註解，先幫下游跳警告提醒哪邊可能會壞。

## Project Valhalla 跟 Android 吃不吃得到

這次官方花這麼多篇幅講 JVM，主要是磨了十幾年的 Project Valhalla 終於在 JDK 28 放出 value classes preview。

不過 kotlin 的 full value classes 沒綁死 JDK 28，舊版 JVM 或其他平台一樣能寫，只是要靠兩個獨立的 compiler flag 分開開。只想試語言特性的話，gradle 加 `-Xfull-value-classes` 就行：

```kotlin
kotlin {
    compilerOptions {
        freeCompilerArgs.add("-Xfull-value-classes")
    }
}
```

真要編譯成 JVM Valhalla value classes 吃到 runtime 最佳化，編譯跟執行兩邊都得拉到 JDK 28 以上，再把 `-Xvalhalla-value-classes` 跟 `--enable-preview` 一起掛上去：

```kotlin
kotlin {
    jvmToolchain {
        languageVersion.set(JavaLanguageVersion.of(28))
    }
    compilerOptions {
        freeCompilerArgs.addAll(
            "-Xfull-value-classes",
            "-Xvalhalla-value-classes",
            "-Xjvm-preview"
        )
    }
}

tasks.withType<JavaExec> {
    jvmArgumentProviders.add(CommandLineArgumentProvider { listOf("--enable-preview") })
}
```

大家最常問的還是開了 Valhalla 到底能省多少，我直接去翻了 [JEP 401](https://openjdk.org/jeps/401) 跟幾份公開實測。傳統 JVM 物件就算只包幾個欄位，光 object header 至少就吃掉 64 bits，還要多一層 32 或 64-bit 指標轉一手，拿掉身分後 JVM 才有機會在陣列跟欄位做 reference flattening，或交給 C2 JIT 拆進暫存器做 scalarization，把指標跳轉跟 GC 壓力砍掉（這塊在 [JVMLS 2025 筆記](https://inside.java/2025/10/31/jvmls-jep-401/) 講得滿細的）。

先講數字來源跟邊界。

JetBrains 針對 Kotlin 2.5.0 Alpha 配 JDK 28 自己還沒有出正式的 JMH 或記憶體實測報告，能對照的只有早期 Valhalla build 的公開數據。

OpenJDK 那邊用 `jdk-26-jep401ea2` 跑過 50,000,000 筆 `LocalDate[]` 走訪，暖機後從大概 71.9 ms 掉到 25.0 ms，[官方實測文](https://inside.java/2025/10/27/try-jep-401-value-classes/) 寫將近 3x 加速。

至於 Kotlin 這邊的數字，[KEEP-0454](https://github.com/Kotlin/KEEP/blob/main/proposals/KEEP-0454-better-immutability-value-classes-MFVC.md) 引用的 [valhalla-benchmarks](https://github.com/zhelenskiy/valhalla-benchmarks) 在 `JDK 23-valhalla` 跑過 1,000,000 筆 `array.sum`。沒走泛型的 `Inline32int`（`366,060 ns/op`）確實已經貼近 `Primitive32int`（`311,935 ns/op`）。

不過一遇到泛型或巢狀結構就沒那麼好看了：泛型 `InlineOpt` / `QOpt<T>`（`765,207 ns/op`）跟 `IdentityOpt` / `ROpt<T>`（`788k–811k ns/op`）幾乎沒拉開，巢狀 64-bit `Inline64int` / `Q64int`（`1,271,100 ns/op`）甚至比 `Primitive64long`（`311,849 ns/op`）跟 `Primitive64int`（`627,746 ns/op`）還慢，並不是掛上關鍵字就保證變快。

## Valhalla 扁平化退化跟撕裂限制

Valhalla 也不是無條件扁平，我個人覺得最容易卡住的還是硬體上的 64-bit 上限。

JEP 401 規定可變的扁平欄位或陣列格必須滿足硬體原子寫入，實務上限就是 <= 64 bits。一旦加上 >= 1 bit 的 null flag，連單一 `Double` 都要至少 65 bits；像 `LocalDateTime` 塞進可變欄位就撐破 64 bits，只能退回 heap pointer（只有不可變 value class 欄位跟 C2 暫存器純量化不受這個寬度限制）。

想硬壓超過 64 bits 也不是不行，[Draft JEP 8316779](https://openjdk.org/jeps/8316779) 就在討論用 `Range!` 這類非空型別搭 `implicit` 建構子拿掉 null flag，甚至掛 `LooselyConsistentValue` 放寬原子性，代價就是多執行緒 data race 時可能出現 struct tearing，跟以前沒處理好 `long` 或 `double` 一樣。

老實說這點我不太敢開。

另外只要轉型成 `Object` 或 `Any`、當成介面型別來用、塞進被型別擦除的泛型 `Box<T>` 或 `List<T>`、缺 `LoadableDescriptors`，或是還在 C2 暖機前的 interpreter 與 C1 階段，JVM 一樣會退回 heap 裝箱。

那寫 Android 的到底吃不吃得到？

老實說目前吃不到。

Android 跑的是 ART 不是 JDK 28，而且 Kotlin 2.5.0 full value classes 配 ART 或 R8 目前也沒有任何公開的 CPU 或記憶體對比數據。按照 [KEEP-0454](https://github.com/Kotlin/KEEP/blob/main/proposals/KEEP-0454-better-immutability-value-classes-MFVC.md) 規劃，Stage 1 會先編譯成一般 boxed class，Android 端能壓掉多少就看 release build 的 [R8 最佳化](https://developer.android.com/topic/performance/app-optimization/enable-app-optimization) 能不能把小方法 inline 順便消除區域包裝，只是碰到 `List<T>` 這種泛型集合，R8 一樣沒辦法幫多欄位 value class 做 heap 扁平化。

至於 Native、JS 跟 Wasm 的最佳化官方還在研究，JS、Swift Export 跟 C interop 那些改進也還在 roadmap 上。

## 原本的 @JvmInline 會被廢掉嗎

不會。

我原本也以為都有 full value classes 了，單欄位的 inline class 是不是乾脆收掉，結果官方沒砍，從 Kotlin 2.5.20 開始反而拉成跨平台通用的 `inline value class`（對 kotlin `inline` 編譯期攤平機制不熟的，也可以先翻我之前記的那篇 [inline, noinline, crossinline 筆記](https://boochlin.com/?p=655)）：

```kotlin
inline value class Age(val age: Int) {
    init { require(age >= 0) }
}
```

原因很實際。這點 [KEEP-0468](https://github.com/Kotlin/KEEP/blob/main/proposals/KEEP-0468-inline-value-classes.md) 也講得很明。

序列化套件或跨平台 interop 需要明確知道這個型別在 memory 裡是不是一定拆成底層那個單一欄位，不能等 runtime 自己決定。只要專案沒開 `-Xfull-value-classes`，以後不管哪個平台寫 `value class`，都還是得補上 `inline` 或 `@JvmInline`。

我自己寫 Compose 的時候就常碰到一個很標準的例子：[`IntOffset`](https://developer.android.com/reference/kotlin/androidx/compose/ui/unit/IntOffset)。

翻開 AOSP 的 [`IntOffset.kt`](https://raw.githubusercontent.com/androidx/androidx/androidx-main/compose/ui/ui-unit/src/commonMain/kotlin/androidx/compose/ui/unit/IntOffset.kt)，它其實就是 `@Immutable @JvmInline public value class IntOffset(public val packedValue: Long)`，裡面靠 [`packInts`](https://raw.githubusercontent.com/androidx/androidx/androidx-main/compose/ui/ui-util/src/commonMain/kotlin/androidx/compose/ui/util/InlineClassHelper.kt) 把兩個 32-bit `Int` 硬塞進一個 64-bit `Long`（註解也明寫這樣在原生陣列裡才不會裝箱）。跑動畫或寫 `Modifier.offset { IntOffset(x, y) }` 時，每一幀傳的都是一個 primitive `Long`，不用像雙欄位 `data class` 那樣一直生 heap 物件。

Google 官方也沒有公布 `IntOffset` 跟 `data class` 實測差幾趴，只是這種位元打包省分配的結構差別滿直覺的，寫過幾次動畫就很有感。

不過就算有 `@JvmInline`，照 [Kotlin 官方 inline class 文件](https://kotlinlang.org/docs/inline-classes.html)，只要變成 `IntOffset?`、塞進 `List<IntOffset>` 或泛型 `State<IntOffset>`，它還是會退回 wrapper 裝箱（另外 [KEEP-0454](https://github.com/Kotlin/KEEP/blob/main/proposals/KEEP-0454-better-immutability-value-classes-MFVC.md) 也有提，Compose 端若碰到不穩定參數走 strong skipping 比 `===`，重新建盒還是可能多觸發重組）。

## 沒了物件身分之後要注意的事

value class 只看資料內容，沒有傳統物件的「身分」（identity），拿它做參照比對 `===` 或丟進 `synchronized` 當鎖都不合理。

在 JVM 上拿去鎖甚至會直接在 runtime 炸掉。

Kotlin 2.5.20 以後會陸續補更完整的靜態分析，除了攔掉 `===` 跟 `synchronized`，也會把多執行緒 lambda 捕獲 value class 變數的邊界檢查補上（有興趣可以翻 [KEEP-0463](https://github.com/Kotlin/KEEP/blob/main/proposals/KEEP-0463-var-capture-in-escaping-lambdas.md)）。

另外 Kotlin 2.5.0 已經先給了一個 `-Xstrict-equality-for-structural-classes` 選項（對應 [KEEP-0456](https://github.com/Kotlin/KEEP/blob/main/proposals/KEEP-0456-equals.md)），開了之後拿完全不相干的型別做 `==` 或 `!=`（例如拿 `Point` 跟 `Rectangle` 硬比）就會直接跳警告，連原本的 `data class` 跟 `enum` 也一起受惠。

這招很實用。

大概先記到這邊。

詳細的時間表跟原文說明直接看 [JetBrains 官方這篇](https://blog.jetbrains.com/kotlin/2026/12/value-classes-in-kotlin-2-5-0-and-beyond/) 比較快。
