# Kotlin Flow 的 .catch 全部照接，連 AssertionError 也吞掉不肯 crash

> 原文網址：https://boochlin.com/?p=1731
> 發布日期：2026-12-27
> 文章編號：1731

![Refused to Crash — Kotlin Flow catch Throwable Trap Cover](../../assets/images/kotlin_flow_catch_bug_cover.webp)

寫 Kotlin Flow 時，很常為了擋住網路斷線或 timeout，順手在後面補一段 `.catch { emit("fallback-value") }`。

看起來很安全。

問題是 `.catch` 接的不只是 `IOException`。

連不該繼續活著的 bug，它也一併吞掉了。

## 壞掉的狀態照樣繼續跑

假設資料流 upstream 在算快取大小，某個不變條件破了，程式丟出 `AssertionError("Invariant violated: cache size became negative")`。

照理說這種狀況 app 應該當場當掉，讓 Firebase Crashlytics 收到 stack trace 通知人來修 bug。

結果後面掛著那行 `.catch { emit("fallback-value") }`，flow 就把它當成普通網路逾時處理，照樣吐出 fallback 值。

畫面沒當掉。

Crashlytics 一片安靜。

整個 app 帶著已經損毀的 state 繼續往下跑，甚至可能一路寫進本機資料庫或送回 server。

比起直接當掉，這種安靜吞錯的狀況更難 debug，因為你連 log 裡出過事都看不出來。(這種回傳預設值的寫法最常掩蓋現場)

同樣會被吞掉的還有 `TODO()` 丟出來的 `NotImplementedError`，甚至連 `OutOfMemoryError`、`StackOverflowError` 這類 JVM 層級的致命問題，在沒過濾的 `.catch {}` 面前全都會變成你的 fallback。

## Throwable 站在最頂端

打開 `kotlinx.coroutines.flow` 的原始碼看一眼，`.catch` 的函式簽名其實寫得很清楚：

```kotlin
public fun <T> Flow<T>.catch(
    action: suspend FlowCollector<T>.(cause: Throwable) -> Unit
): Flow<T>
```

它攔截的是 `Throwable`，不是 `Exception`。

在 JVM 跟 Kotlin 的例外階層裡，`Throwable` 站在最頂端，往下才分成兩條路：一條是可恢復的操作失敗 `Exception`（像是 `IOException` 或連線逾時），另一條是代表程式邏輯崩壞或系統資源耗盡的 `Error`（例如 `AssertionError`、`NotImplementedError`、`OutOfMemoryError`、`StackOverflowError`）。

寫一個沒過濾型別的 `.catch {}`，等於拿同一個籃子去接這兩條完全不同性質的路。

很危險。

![Kotlin Flow catch 攔截 Throwable 與 Error/Exception 分流圖解](../../assets/images/kotlin_flow_throwable_catch_diagram.webp)

## CancellationException 的邊界順手釐清

我自己以前也常搞混 `Flow.catch` 跟協作式取消之間的關係。

`Flow.catch` 本身只抓 upstream 拋出的例外，而且內部會比對下游 collector 的 `Job`，所以來自下游取消的 `CancellationException` 不會被 `.catch` 攔截。

會讓結構化併發破功、連取消訊號一起吞掉的寫法，通常是在 flow operator（像 `map` 或 `onEach`）裡面手寫 `runCatching { ... }`。

因為 `runCatching` 底層是用 `try/catch (e: Throwable)` 包住整段程式，沒自己補上 `CancellationException` rethrow 的話，協作式取消就會在這裡斷掉。

原因我也不知道標準函式庫當初怎麼會這樣設計，反正我自己現在寫 coroutine 時幾乎不用 `runCatching`。

## 改用型別白名單或封裝 helper

最穩的做法是在 `.catch` 裡先做型別守衛，只接自己真的打算恢復的例外：

```kotlin
import java.io.IOException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch

fun Flow<String>.withNetworkFallback(fallbackValue: String): Flow<String> =
    catch { cause ->
        if (cause !is IOException) throw cause
        emit(fallbackValue)
    }
```

如果這條資料流有多種可恢復的例外，退一步至少也要把 `Error` 跟 `CancellationException` 擋在外面：

```kotlin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch

fun Flow<String>.withSafeFallback(fallbackValue: String): Flow<String> =
    catch { cause ->
        if (cause is Error || cause is CancellationException) throw cause
        emit(fallbackValue)
    }
```

不過我自己更偏好第一種白名單寫法，因為 Kotlin 的 `check()` 與 `require()` 拋出的是 `IllegalStateException` 跟 `IllegalArgumentException`，它們繼承自 `Exception` 而不是 `Error`。

只排除 `Error` 的話，`check()` 檢查失敗一樣會被當成可恢復例外吞掉。

為了避免幾個月後回來改 code 時又順手寫錯，乾脆抽成 `inline` + `reified` extension API，讓型別限制直接寫死在函式簽名上：

```kotlin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.FlowCollector
import kotlinx.coroutines.flow.catch

inline fun <T, reified E : Throwable> Flow<T>.catchTyped(
    noinline action: suspend FlowCollector<T>.(E) -> Unit
): Flow<T> = catch { cause ->
    if (cause is E) {
        action(cause)
    } else {
        throw cause
    }
}

fun <T> Flow<T>.catchExceptions(
    action: suspend FlowCollector<T>.(Exception) -> Unit
): Flow<T> = catch { cause ->
    if (cause is CancellationException || cause is Error) throw cause
    if (cause is Exception) {
        action(cause)
    } else {
        throw cause
    }
}
```

我自己平常習慣優先用 `catchTyped`，呼叫端只要寫 `dataFlow.catchTyped<String, IOException> { emit("fallback-value") }`，靠 `inline` 加 `reified` 在編譯期直接展開 `is E` 判斷，既不用反射也不會誤吞別的型別。

夠清楚。

如果上層真的需要接多個不同類別的 `Exception` 才改用 `catchExceptions`，這樣至少還是能先把 `Error` 跟 `CancellationException` 放行。

下次再出現 `AssertionError("Invariant violated: cache size became negative")` 或漏刪的 `TODO()`，程式就會照規定當掉，Crashlytics 也收得到現場紀錄。

差很多。

## 參考資料

- [My Kotlin Flow Refused to Crash, and That's the Bug (Chetan Garg)](https://chetan-garg36.medium.com/my-kotlin-flow-refused-to-crash-and-thats-the-bug-a6e8ace86845)
