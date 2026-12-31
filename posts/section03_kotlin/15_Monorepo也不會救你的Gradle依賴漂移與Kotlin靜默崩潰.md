# Monorepo 也不會救你：Gradle newest wins 配上 Kotlin Partial Linkage，編譯全綠上線才炸

以前我以為所有 feature module 都收進同一個 Monorepo，依賴衝突這種事就不用擔心了。

其實沒有。

只要兩個 module 各自在 `build.gradle.kts` 裡寫死版本號，一樣會踩坑。

拿 `kotlinx-datetime` 來說就很常見。`feature-auth` 寫死 `0.6.2`，`feature-orders` 升到 `0.7.0`（`0.7.0` 拿掉了自己的 `kotlinx.datetime.Instant`，改用 stdlib 的 `kotlin.time.Instant`）。

```kotlin
// feature-auth/build.gradle.kts
implementation("org.jetbrains.kotlinx:kotlinx-datetime:0.6.2")

// feature-orders/build.gradle.kts
implementation("org.jetbrains.kotlinx:kotlinx-datetime:0.7.0")
```

整包專案 build 起來全綠沒警告，結果一打開登入頁就 crash。

## Monorepo 擋不住的原因

問題出在 Gradle 解析 `classpath` 的方式。

Gradle 是每個 configuration 分開算的。`feature-auth` 編譯時 `compileClasspath` 只有它自己要的 `0.6.2`，編譯器就把 `kotlinx.datetime.Instant` 寫進 bytecode，直到最後 app 組裝 `runtimeClasspath` 同時看到 `0.6.2` 跟 `0.7.0` 時，預設的 **newest wins** 才會選 `0.7.0`。

Android 這邊至少會丟 `NoClassDefFoundError` 告訴你少哪個 class，大概一小時內找得到原因。

## KMP / iOS 更難查

Kotlin/Native 編譯單一 module 產出的是序列化 IR 的 `.klib`（不是機器碼），裡頭只記對外呼到的 symbol 參考。

以前 link framework 遇到找不到目標的 symbol 會直接編不過。

但 Kotlin `1.9.0` 起預設改用 **Partial Linkage**：找不到符號時不擋 build，改成插一段執行到才丟 `IrLinkageError` 的 stub。`1.9.20` 起預設不印警告，到了 `2.4.0` 也不能關掉它。

framework 照樣打包成功，app 照樣啟動。等 iOS 端點到那個沒測過的冷門頁面才突然 crash，log 還指著一個 iOS 工程師平常根本不會碰的共用 module 符號。

真的蠻煩。

## 容易踩到的 Kotlin ABI 改動

這種問題也不限於 `kotlinx-datetime`，任何常用 lib 只要做過「原始碼相容但二進位不相容」的改動，Gradle 看版本號根本判斷不出來。

像 `default arguments` 會編出帶 bitmask 的 `$default` overload，中間多插一個參數簽名就變了。`inline` function 會把 body 複製進呼叫端，舊呼叫端裡可能還留著新版刪掉的 `@PublishedApi internal` helper。

`const val` 更討厭，舊值直接內嵌進呼叫端，不 crash 只默默給錯數字，我最不想查這種。

另外還有 `data class` 多欄位改 `copy()` 簽名、`sealed` 或 `enum` 加新分支讓舊 `when` 掉進 synthetic throw，以及 `value class` 帶 hash suffix 的 name mangling，這些跟之前寫 [Kotlin 2.5 Value Classes](https://boochlin.com/?p=1649) 時記下來的 ABI 風險完全是同一回事，反正 source 相容跟 binary 相容從來就不是同一組保證。

## 實際能擋住的做法

靠 code review 肉眼抓太累，我自己比較傾向直接交給工具擋。

第一個是全部收進單一 `libs.versions.toml`，不要把版本字串寫死在各 module 裡。如果有多個 repo，就把 catalog 打包成 artifact 共用：

```kotlin
// settings.gradle.kts
dependencyResolutionManagement {
    versionCatalogs {
        create("libs") {
            from("com.example:version-catalog:2026.8.1")
        }
    }
}
```

第二個是把 KMP Native 的 Partial Linkage 紀錄拉成編譯錯誤（記得對照自己的 Kotlin 版本，2.4 之後已經大幅減少不會炸執行期的誤報）。因為 Partial Linkage 跑在 **link 階段**，參數要掛在 `binaries`（或 `KotlinNativeLink` task），不要掛在 `compilations`：

```kotlin
import org.jetbrains.kotlin.gradle.plugin.mpp.KotlinNativeTarget

kotlin {
    targets.withType<KotlinNativeTarget>().configureEach {
        binaries.configureEach {
            freeCompilerArgs += "-Xpartial-linkage-loglevel=ERROR"
        }
    }
}
```

第三個是 CI 還是得跑真實目標（包含 iOS 模擬器）的跨模組整合測試。

只跑 JVM mock 單元測試就算全綠，也永遠不知道 Native 那邊的 `.klib` 到底能不能活著連起來。

## 參考資料

- [Runtime crashes hiding in your Gradle files (Touchlab)](https://touchlab.co/gradle-transitive-dependency-resolution)
- [Kotlin 2.5.0 的 Full Value Classes：跟 data class 差在哪，Android 吃得到嗎](https://boochlin.com/?p=1649)
