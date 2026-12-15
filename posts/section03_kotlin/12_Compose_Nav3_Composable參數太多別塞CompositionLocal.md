# Jetpack Compose 配 Navigation 3：一個 Composable 塞 8 個跳轉 callback 很醜，但別塞進 CompositionLocal

寫 compose 的 Navigation 3 一陣子，有個畫面設計上的小煩惱，就是單一頁面的跳轉 callback 很容易越長越多。

其實我也不太確定大家平常怎麼解這題。

Navigation 3 不建議把整條 `backStack` 直接傳進畫面裡，每個能跳出去的地方都要各自拉一個 callback 出來，小頁面一兩個還好，一碰到首頁或聊天列表這種四處都能連出去的畫面，隨便就 8 個地方要跳，參數列拉出來整整一排 (看久了真的有點煩)。

```kotlin
@Composable
fun ChatList(
    chats: List<Chat>,
    onChatClick: (Chat) -> Unit,
    onSearchClick: () -> Unit,
    onProfileClick: () -> Unit,
    onSettingsClick: () -> Unit,
    // ...後面再接 4 個
) {
    // ...
}
```

這時候蠻容易想偷懶，乾脆全塞進 `CompositionLocal` 算了。

寫法也蠻直覺的，把每個跳轉都宣告成 top-level 的 `staticCompositionLocalOf`，再到 `NavDisplay` 的 `entryProvider` 裡面用 `CompositionLocalProvider` 包起來，這樣底下 `ChatList` 參數就只剩一個 `chats`。

```kotlin
val LocalOnChatClick = staticCompositionLocalOf<(Chat) -> Unit> {
    error("LocalOnChatClick not provided")
}
val LocalOnSearchClick = staticCompositionLocalOf<() -> Unit> {
    error("LocalOnSearchClick not provided")
}

// 在 NavDisplay 的 entryProvider 裡提供
entry<ChatListKey> {
    CompositionLocalProvider(
        LocalOnChatClick provides { chat -> backStack.add(ChatKey(chat.id)) },
        LocalOnSearchClick provides { backStack.add(SearchKey) },
        // ...其他 6 個
    ) {
        ChatList(chats)
    }
}
```

裡面要跳頁就自己拿 `LocalOnChatClick.current` 來叫。

```kotlin
@Composable
fun ChatList(chats: List<Chat>) {
    val onChatClick = LocalOnChatClick.current
    // ...
    ChatListItem(chat, Modifier.clickable { onChatClick(chat) })
}
```

看起來好像清爽不少，不過我自己後來覺得這樣寫其實沒比較省事，反而多了一堆要擔心的東西。

## 參數變少了，但麻煩只是換個地方躲

一個首頁本來就會連去 8 個地方，就跟大車站本來就有 8 個出口一樣，把外面的指標牌收起來，出口數量還是沒變，只是大家得進去慢慢問路。

這裡道理差不多。以前掃一眼 `ChatList(...)` 的參數列大概就知道這頁會連去哪裡，現在只看參數完全猜不到，得把整個 function body 從頭翻一遍，一個一個找裡面到底藏了幾個 `LocalXxx.current`，要追 code 其實蠻累的。

而且實際上寫的 code 根本沒變少。那 8 個 callback 一個都沒省下來，只是從原本呼叫的地方搬進 `CompositionLocalProvider`，外面還得多補 8 段 top-level 的 `staticCompositionLocalOf` 宣告。

我自己最在意的還是除錯時機整個往後延了。乖乖寫在參數裡，少傳一個 callback 連編譯都過不了，塞進 `CompositionLocal` 之後，哪天要把 `ChatList` 拿去別的流程用，或是單純開個 `@Preview` 跟 UI test 忘記包外層的 Provider (寫測試忘記包這種事還蠻常發生的)，編譯照樣綠燈，等畫面一 compose 就直接 crash 噴 `IllegalStateException`。

這點不太划算。

## 參數真的太多怎麼辦

我自己大多數時候就放著不動。

核心頁面本來就是中繼站，參數列長一點就讓它長一點，把這 8 個 callback 命名寫清楚對齊就好，這頁本來就能跳這麼多地方，不見得算是什麼 code smell。

如果 call site 真的傳到受不了，或是中間夾了兩三層子元件得一層一層往下傳，我比較偏向把同一畫面的動作收成一個 `sealed interface` 事件，像 `onEvent: (ChatListEvent) -> Unit` 那樣，或者包成這畫面專用的 holder interface 傳進去。

至少它還留在參數列上，compiler 還是會幫忙盯著，漏接一個分支編譯就報錯，跟藏在 tree 裡的隱性依賴不太一樣。

至於 `CompositionLocal` 本身還是好用的，像 Theme、字體、`LocalContext`、`LocalDensity` 這類整棵樹都可能用到的環境設定就很適合交給它，單一頁面的導航出口就不太需要塞進去了。

參考資料：[Too many parameters in one composable? (Kai Zhu)](https://rengwuxian.com/blog/nav-3-multi-out-en/)
