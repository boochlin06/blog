# LazyColumn 的 contentType 千萬別塞 item.data：一行寫錯就把整個 Reuse Pool 撐成記憶體洩漏

寫 Compose 清單時，`contentType` 塞錯一個值，整個 reuse pool 就會直接變記憶體洩漏。

看過一個 Compose Desktop（JetBrains Jewel `BasicLazyTree`）重現案例：畫面明明最多只留 1,024 筆資料（每次加 1,024、砍掉舊的 1,024），按個七次後在 JVM 端用 `jcmd <PID> GC.heap_dump` 倒出來丟進 Eclipse MAT，heap 裡居然硬生生卡著超過 7,000 個舊 node 死都不放。

兇手就藏在這一行：

```kotlin
// 錯：item.data 帶每筆唯一的字串或 id
itemsIndexed(
    items = flattenedTree,
    key = { _, item -> item.id },
    contentType = { _, item -> item.data },
) { index, element ->
    // 畫面節點
}
```

Compose 的 `LazyColumn` 是拿 `contentType` 當 reuse pool 的 bucket key。

如果塞進去的是 `item.data`，裡面又剛好有每筆唯一的字串或 id，滑過去一筆他就開一個新 bucket，之後再也用不到，舊的 `LayoutNode` 就一直留在池子裡。

順帶被拖下水的還有 lambda。

舊 `LayoutNode` 上面的 modifier 綁著 `onSelectedIndexesChange`，裡面不小心捕獲了整個 `flattenedTree` 清單快照（大概 63 kB 左右），因為 strong reference 還活著，GC 根本收不掉。

改法很簡單，把 `contentType` 收斂回有限的型別（`::class`、enum 或 sealed class 都行）：

```kotlin
// 對：回傳有限且穩定的型別（只會有幾個 bucket）
itemsIndexed(
    items = flattenedTree,
    key = { _, item -> item.id },
    contentType = { _, item -> item.data?.let { it::class } },
) { index, element ->
    // 畫面節點
}
```

像 Jewel 的 `BasicLazyTree` 只有 `Tree.Element.Node` 跟 `Leaf` 兩種，改完後池子就縮回兩個 bucket。

那個案例順便把 `flattenTree()` 裡幾個暫存 list 的配置也清掉了，最後 retained heap 降了大概 71%。

說真的，我以前寫 `contentType` 也很順手就丟整個 item。

我自己現在就記一件事：key 要唯一，`contentType` 越少種越好。

## 參考資料

- [The One-Liner That Was Eating Our Memory (Touchlab)](https://touchlab.co/the-one-liner-that-was-eating-our-memory)
