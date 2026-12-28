# ViewModel 建構子能直接塞 CoroutineScope：寫測試不用再碰全域 Dispatchers.setMain

> 原文網址：https://boochlin.com/?p=1760
> 發布日期：2026-12-29
> 文章編號：1760

![VIEWMODEL SCOPE OVERRIDE — Xiaolongbao Dev Snack](../../assets/images/snack_viewmodel_scope_xiaolongbao.webp)

以前測有用到 `viewModelScope` 的 `ViewModel`，幾乎都要掛一條 `MainDispatcherRule` 去改全域 `Dispatchers.setMain()`（像 `FunnyVote` 的 test 目前也還是這樣寫），不但多一層樣板，測試一改全域狀態也沒辦法安全平行跑。

其實從 Lifecycle `2.8.0` 開始，`ViewModel` 就多開了兩個 overload 建構子：

```kotlin
ViewModel(viewModelScope: CoroutineScope)
ViewModel(viewModelScope: CoroutineScope, vararg closeables: AutoCloseable)
```

裡面會把你傳進去的 `CoroutineScope` 包成 `CloseableCoroutineScope` 存進 `VIEW_MODEL_SCOPE_KEY`，之後讀 `viewModelScope` 拿到的就是這一顆，不會再 lazy 建預設的。

用法很直覺：

```kotlin
class UserViewModel(
    private val repository: UserRepository,
    // 正式環境走 Main.immediate，寫 test 再換 TestScope
    scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
) : ViewModel(scope) {
    val user = MutableStateFlow<User?>(null)

    fun load(id: String) {
        viewModelScope.launch {
            user.value = repository.fetchUser(id)
        }
    }
}
```

*(如果專案有用 Koin `viewModelOf(::UserViewModel)` 這類反射註冊，記得改用次建構子或手動 factory，免得多出未註冊參數。)*

寫 test 的時候再搭 `androidx.lifecycle:lifecycle-viewmodel-testing:2.9.0+` 的 `viewModelScenario`，直接把 `runTest` 的 `backgroundScope` 塞進去就行：

```kotlin
@Test
fun `load fetches user on viewModelScope`() = runTest {
    val repository = FakeUserRepository(User(id = "1", name = "Ada"))

    viewModelScenario {
        UserViewModel(repository, scope = backgroundScope)
    }.use { scenario ->
        scenario.viewModel.load("1")
        advanceUntilIdle()
        assertEquals("Ada", scenario.viewModel.user.value?.name)
    }
}
```

三個小細節順手記一下。

第一，傳進去的 scope 會在 `onCleared()` 之前自動 cancel，`.use` 結束就會順便清掉 `ViewModel`。

第二，手上如果還有其他要跟著釋放的資源，直接塞進 `ViewModel(viewModelScope, vararg closeables)` 一起收。

第三，只要是讀 `this.viewModelScope` 的 extension 或 lib，都會自動吃到你覆寫的那一顆，不用每個地方各自再傳 dispatcher。

## 參考資料

- [Overriding viewModelScope (Marcello Galhardo)](https://marcellogalhardo.dev/posts/overriding-viewmodel-scope/)
- [Unit testing ViewModels with ViewModelScenario (Android Developers)](https://developer.android.com/topic/libraries/architecture/viewmodel/viewmodel-testing)
