# 純 Kotlin 模組還是會爆 NPE：Platform Type (T!) 靠型別推斷跨界偷渡跟三個防線

我以前一直覺得，只要上層業務模組是純 Kotlin、完全沒 `import java.*`，就不會被 Java 的 null 雷到。

其實會。

問題就出在單行表達式函式加型別推斷。

底層 repo 如果這樣接一支沒標 `@Nullable` 或 `@NotNull` 的 Java API：

```kotlin
// 💣 邊界函式靠型別推斷，回傳型別其實是 String!（Platform Type）
fun loadToken() = legacyJavaClient.fetchToken()
```

這個 `String!` 會順著回傳值一路穿過純 Kotlin 模組（連經過泛型函式轉發都留得住），上層呼叫端編譯全綠，執行期吐 `null` 下來照樣爆 NPE。

更陰的是集合型別。

就算你顯式寫死回傳 `List<User>`，編譯器插的 `Intrinsics.checkNotNullExpressionValue` **只檢查 List 外殼不是 `null`**，不會走進去查裡面的元素；Java 塞 `[user, null]` 進來一樣拖到下游讀 `list[1].name` 才炸。

順便記一個我在自家純 Kotlin 專案（`FunnyVote`）也瞄到的表兄弟地雷。

Retrofit 還掛著 `GsonConverterFactory` 的話，Gson 走 Java 反射跟 `Unsafe` 直接寫欄位，會直接跳過 Kotlin 非空建構子跟預設值把 `null` 塞進 `String`。

防法就三招：

```kotlin
// 1. 邊界強制顯式宣告可空性，別偷懶推斷
fun loadToken(): String? = legacyJavaClient.fetchToken()

// 2. Gradle 開 explicitApi()，沒寫回傳型別直接編不過
kotlin {
    explicitApi()
}
```

第三招是自己管得到的 Java 套件直接掛 JSpecify 的 `@NullMarked`（Kotlin 2.1+ 原生支援），至於 Retrofit 序列化就乾脆換掉 Gson 改用 `kotlinx.serialization`。

說真的，Kotlin 的 null safety 只保護邊界裡頭，邊界沒關好一樣漏水。

## 參考資料

- [Beware of Platform Types in Kotlin (ProAndroidDev)](https://proandroiddev.com/beware-of-platform-types-in-kotlin-47b96f9e3419)
