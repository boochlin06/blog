# Kotlin 的 init block 到底什麼時候跑：為什麼 non-null String 會印出 null

平常寫 kotlin 寫久了，建構子裡有啥要跑的通常都是直接往 init 裡面丟，也很少去想它跟下面那些變數到底誰先誰後，直到注意起順序擺錯時，明明是 non-null 的 `String` 執行期還是會印出 `null` 而且完全不報錯，才順手把這套初始化規則理了一遍。

先看這段 code，如果把屬性寫在 init 後面，中間又多包了一層 function 去讀它，編譯完全會過，連 warning 都沒有。

```kotlin
class Profile(name: String) {
    val displayName = name.trim()

    init {
        println(describe()) // 印出 greeting = null
    }

    val greeting: String = "Hi, $displayName"
    fun describe() = "greeting = $greeting"
}
```

跑起來就是直接印 `greeting = null`。如果是直接在 init 裡面寫 `println(greeting)` 的話，compiler 倒還會跳 `Variable 'greeting' must be initialized` 幫你擋掉，但是多包一層 `describe()` 它就看不出來了。

主要原因是 kotlin 在初始化物件的時候，並不是把所有屬性都設完才跑 init，除了建構子括號裡宣告的那些會最先處理之外，寫在 class 裡面的屬性跟 init block 其實是混在一起，照你寫的順序一行一行從上往下跑，像下面這樣 1、2、3、4 依序執行。

```kotlin
class Profile(name: String) {
    val displayName = name.trim()       // 1
    init { println("first init") }      // 2
    val greeting = "Hi, $displayName"   // 3
    init { println("second init") }     // 4
}
```

所以前面那段在跑 init 的當下，底下的 `greeting` 那行根本還沒輪到，轉成 bytecode 之後它就是一個普通的 java field，還沒賦值之前 JVM 裡放的就是預設值（物件是 `null`、數字是 `0`、布林是 `false`），kotlin 的 null safety 這裡也救不了。

解法沒啥特別的，屬性寫在會讀它的 init 上面就對了。

另外如果是 `lateinit var`，在 init 裡還沒給值就先讀一樣能過編譯，只是跑起來會直接丟 `UninitializedPropertyAccessException`；反過來如果在 init 裡先賦值才讀，compiler 還會跟你說那根本用不到 `lateinit`。

## 繼承跟 open method 也會踩到

父子類別也有一樣的問題，父類別的初始化一定會先跑完才輪到子類別自己的屬性，所以父類別的 init 如果去呼叫一個 open function，子類別又 override 它去拿自己身上的欄位，跑起來又是 `null`。

```kotlin
open class Screen {
    init { println("title = ${title()}") }
    open fun title(): String = "Untitled"
}

class HomeScreen : Screen() {
    private val name = "Home"
    override fun title() = name
}

// 建構 HomeScreen() 時會印出 title = null
```

`Screen` 的 init 呼叫 `title()` 時已經分派到 `HomeScreen` 的版本，但這時候 `name` 還沒初始化完，以前寫 java 就看過類似的狀況，官方文件也一直講不要在 constructor 跟 init 裡呼叫 open member，只是我自己重構抽出父類的時候偶爾還是要小心別寫順手。

## secondary constructor 跟 bytecode 裡其實沒有 init()

之前在網路上常看到有人說 compiler 會把 init 複製進每一個 constructor，不過實際看反編譯出來的東西其實不完全是這樣。只要有寫 primary constructor，secondary constructor 強制得先用 `this(...)` 委派過去，所以 compiler 只會把 init 貼進 primary constructor 裡面一次，secondary constructor 自己的程式區塊一定是最後才執行。

```kotlin
class Download(val url: String) {
    init { println("init: $url") }

    constructor() : this("https://example.com/file.zip") {
        println("secondary body")
    }
}
```

拿 Kotlin 2.4.21 搭 Vineflower 反編譯出來的結果來看就很清楚(雖然我自己平常懶得特地開反編譯)，bytecode 裡根本沒有什麼 `init()` method，`Download()` 就只是先叫 `this(...)` 再跑自己的 `println`。只有在整個 class 完全沒寫 primary constructor 的時候，每個直接叫 `super(...)` 的 secondary constructor 才會各自拿到一份 init 跟屬性初始化的副本，用 `this(...)` 轉過去的那種就不會重複貼。

## 幾個順手記的邊角規則

這幾點平常偶爾會碰到，就放一起備忘。

data class 的 `copy()` 底層還是走 primary constructor，所以寫在 init 裡的 `require` 會再跑一次，像 `Price(10).copy(amount = -1)` 照樣會丟 `IllegalArgumentException`。

`object` 的 init 是第一次用到才跑一次，`companion object` 的 init 則是外層 class 載入的時候跑，行為基本就跟 java 的 `static` block 差不多。

我自己平常習慣把 init 寫得越短越好，裡面放 `require` 檢查或簡單的欄位推導就行，網路請求跟讀磁碟這些慢東西不要塞進來，因為每個物件建出來都閃不掉 init。

不然之後寫 unit test 真的很麻煩。

參考資料：[When Does the init Block Run in Kotlin?](https://imayankkumar.com/blog/kotlin-init-block/)
