# CreationExtras.inventoryApplication() 這有點跳：解密 ViewModel 依賴注入的演進與解耦邊界

> 原文網址：https://boochlin.com/?p=641
> 發布日期：2025-09-14
> 文章編號：641

---

![](https://boochlin.com/wp-content/uploads/2026/09/post_641_featured_opt-300x300.webp)

之前翻 android 官方 codelab 的範例 code，看到一行 `CreationExtras.inventoryApplication()` 的時候愣了一下，第一眼覺得這寫法有點跳，明明 `CreationExtras` 是框架層的類別，怎麼會直接冒出一個 app 專用的 `inventoryApplication()` 在上面(一開始還以為是官方新加的啥黑魔法)。

其實講白了就只是以前寫 `ViewModel` 沒辦法自己直接 new(生命週期要交給 android 框架管)，偏偏建構 viewmodel 的時候又常要塞 `Application`、`SavedStateHandle` 或 `Repository` 進去，早期沒這套機制的時候，想傳參數就得幫每個 viewmodel 寫一個專屬的 `ViewModelProvider.Factory`，專案一大光是樣板 code 就寫到很煩。

## CreationExtras 裡面裝了啥

`CreationExtras` 就是為了把傳參數這件事統一掉才生出來的東西，骨子裡它就是一個 key-value map(概念上像框架建立 viewmodel 時順手遞過來的工具箱)，平常也不用自己組，畫面呼叫 `viewModel()` 時系統會在幕後把 `Application` 跟 `SavedStateRegistryOwner` 這些環境資訊包進去(後面拿來自動生 `SavedStateHandle` 存 ui 狀態)，有需要也可以自己再往裡面塞資料。

只是直接從這個 map 取值長得蠻囉嗦的。

還沒封裝前，手寫 `ViewModelProvider.Factory` 大概如下

```kotlin
class AppViewModelFactory : ViewModelProvider.Factory {
    override fun <T : ViewModel> create(
        modelClass: Class<T>,
        extras: CreationExtras
    ): T {
        if (modelClass.isAssignableFrom(GameViewModel::class.java)) {
            // 每個 branch 都要重寫一次取值跟轉型
            val application =
                extras[ViewModelProvider.AndroidViewModelFactory.APPLICATION_KEY] as InventoryApplication
            val itemRepository = application.container.itemsRepository

            @Suppress("UNCHECKED_CAST")
            return GameViewModel(itemRepository) as T
        }

        if (modelClass.isAssignableFrom(SettingsViewModel::class.java)) {
            // 換一個 ViewModel 又要再貼一次一樣的東西
            val application =
                extras[ViewModelProvider.AndroidViewModelFactory.APPLICATION_KEY] as InventoryApplication
            val settingsRepository = application.container.settingsRepository

            @Suppress("UNCHECKED_CAST")
            return SettingsViewModel(settingsRepository) as T
        }

        throw IllegalArgumentException("Unknown ViewModel class")
    }
}
```

每多一個 viewmodel 就要再貼一次 `extras[AndroidViewModelFactory.APPLICATION_KEY] as InventoryApplication`。寫起來很煩。

## 搭 viewModelFactory DSL 就懂了

官方範例就是用 kotlin 的 extension function，把上面那段又長又重複的取值跟轉型包成捷徑。

寫法很短

```kotlin
fun CreationExtras.inventoryApplication(): InventoryApplication =
    (this[ViewModelProvider.AndroidViewModelFactory.APPLICATION_KEY] as InventoryApplication)
```

單看這行確實有點突兀，搭著 `viewModelFactory` DSL 一起看就馬上通了。在 `initializer { ... }` 區塊裡面，預設的 receiver(`this`) 型別剛好就是 `CreationExtras`，所以系統內建的 `createSavedStateHandle()` 可以直接叫，掛上去的 `inventoryApplication()` 也能直接叫。

大概長這樣

```kotlin
object AppViewModelProvider {
    val Factory = viewModelFactory {
        initializer {
            val app = inventoryApplication()
            GameViewModel(app.container.itemsRepository)
        }
        initializer {
            val app = inventoryApplication()
            SettingsViewModel(app.container.settingsRepository)
        }
    }
}
```

說穿了就是用官方鑰匙打開工具箱，拿出 `Application` 轉成自訂的 `InventoryApplication`，再做成擴充函式讓呼叫端乾淨一點。

我自己覺得蠻好用的。

而且這樣把依賴抽開後，viewmodel 不用再繼承綁死 android context 的 `AndroidViewModel`，單純繼承 `ViewModel` 就好，後面要寫 unit test 會輕鬆很多。

至於實務上要不要這樣寫，個人覺得看專案規模。

小專案、官方練習或是做 KMP 不想拉肥大的 di 套件時，我自己用 `CreationExtras` 配 `viewModelFactory` 覺得蠻輕量的；如果專案本來就已經掛了 Hilt，那直接標 `@HiltViewModel` 讓工具自動生 factory 還是省事得多(我懶得手動維護一堆 initializer)。

最後留一個我翻資料時想到的碎念。

其實 `ViewModel` 的 constructor 本身應該是要被設定為 `private constructor` 才對，這樣才能直接從語法擋掉有人在外面手滑 new 一份繞過 `ViewModelProvider` 託管(只是實務上因為框架反射、測試或 di 套件需要，大家大多還是開著沒鎖)。

以前怎麼靠 Factory 傳參數跟相關討論，下面這兩篇可以順便看。

[Android — AndoridViewModel透過Factory建立帶有參數的ViewModel如何設定](https://jefflin1982.medium.com/android-andoridviewmodel%E9%80%8F%E9%81%8Efactory%E5%BB%BA%E7%AB%8B%E5%A6%82%E4%BD%95%E8%A8%AD%E5%AE%9A-769e9544db24)

https://blog.csdn.net/vitaviva/article/details/123321254
