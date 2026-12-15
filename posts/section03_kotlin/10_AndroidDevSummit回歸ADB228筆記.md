# Android Dev Summit 回歸重點整理：Android Studio 接 ACP、Android CLI、Compose 圖形跟 Bitmap 記憶體

今年 Android Dev Summit 回歸端出不少新東西，前面看到 Android Studio Rabbit 2 這塊其實蠻有興趣的，不過老實說裡面提到的很多功能我也還沒實際開起來玩(主要還是懶得動現有環境)，就先記幾個看下來覺得之後可能用得到的點。

以前在 Studio 裡面就是綁死自家 Gemini，但是像我或身邊不少人平常其實都是開 Claude Agent、Codex 或是 JetBrains Junie，變成都要另外開一個 terminal 放旁邊跑，然後有 build error 再自己把 stack trace 複製貼過去，說不上多難啦但是久了真的很煩。這次官方透過 ACP 這套 JSON-RPC 協定開放 Bring Your Own Agent，據說可以直接掛超過 40 種支援的 agent，設定在 `Settings > Tools > AI > Agents` 裡面，吃原本的訂閱或 API key 就好，而且 project 結構、logcat、emulator 跟 Compose Preview 都會自己帶過去。

至少不用一直手動貼 log 了。

另外官方這次也端出 Android CLI，不想把整包 Studio 開起來的話(開一次真的蠻吃記憶體的)，直接待在 terminal 也能建專案、裝 SDK、跑 app 或吐 Compose preview 圖出來，官方也順便包了 Android Skills 跟文件庫讓 agent 自己查：

```bash
android create empty-activity --name="My App" --output=./my-app
android sdk install platforms/android-34
android layout
android screen capture -o screen.png
```

裡面 `android layout` 跟 `android screen capture -o screen.png` 我還蠻想試的，以前要讓 terminal 裡的 agent 知道畫面上哪顆按鈕跑版，還要自己拼 adb 截圖塞進去，現在至少可以直接把 UI 階層吐成 JSON 帶座標。但是拿去跑公司那種一堆客製 gradle task 的大 project 會不會突然爆 token，或者一直卡權限確認我也不知道，反正等之後開工試過再說。

## View 進維護模式跟 Compose 圖形更新

官方這次也直接講白傳統 Android View 就是進 maintenance mode 了，以後新功能全部壓在 Jetpack Compose。

好像也是遲早的事。

Compose 1.12 到 1.13 在渲染這塊補了幾個東西，`VectorPainter` 多了 draw cache sharing，透過 `ComposeUiFlags.isVectorDrawCacheSharingEnabled` 預設開啟，畫面上重複的靜態 `ImageVector` 只要大小跟設定一樣就會共用 rasterize 好的快取，少配一些沒必要的 bitmap。蠻實用的。另外還有做多點網格漸層的 `MeshGradientPainter`，`Modifier.border` 現在也原生給接 `ShaderBrush` 配 `RuntimeShader`，加上 progressive blur 跟 `MorphPolygonShape`，總之以前很多要自己硬刻的特效現在都盡量往硬體層丟。

對了，這次還順帶出現一個叫 A2UI 的東西，大致上是讓 agent 吐 JSON 去描述畫面讓 client 自己畫原生 UI。

這個我還沒接過。

老實說跟專案原本的 design system 要怎麼對齊我也不是很清楚，就先記個名字當書籤。

## 聊了一整場 AI 還是要算 Bitmap 記憶體

蠻妙的是，2026 年大家都在聊 agent，官方議程還是特地切了一段出來講 Bitmap 記憶體，說到底正式環境會 OOM 跟掉幀最常出事的還是圖片。

公式一直都沒變，decode 完吃多少 RAM 就是 `width * height * bytesPerPixel`，而且從 API 26 以後像素資料都在 native memory 裡不在 Java heap，只盯著 heap profiler 看常常以為沒事，結果 native 早就頂到天花板被 LMKD 殺掉了。

核心原則還是 Reduce、Reuse、Recycle 老三樣，其中 Reuse 我比較有感，很多半新不舊的專案一邊是舊 View 配 Glide，新寫的 Compose 畫面又順手裝了 Coil(同一個 process 養兩套快取互搶記憶體)，整包 app 統一一個 singleton 的 image loader 還是比較乾淨，不需要 CPU 讀像素的話就盡量用 `Bitmap.Config.HARDWARE` 留在顯示記憶體。至於把 4000x3000 原圖直接 decode 塞進小縮圖這種事，一張就吃快 50MB RAM，滑兩下列表就炸了，該在 server 切圖或 client 先 downsample 就先做，快取上限再跟著視窗大小跟低記憶體訊號清掉就好。

以前踩 2GB 爛裝置的坑就碰過一輪，換成 Compose 底層限制也沒變。

至於 Android XR 眼鏡跟大螢幕的 multi-window、desktop windowing，這兩塊我手上沒實機也沒案子在跑。

就不硬寫了。

參考資料：[Android Developers Backstage #228](https://adbackstage.libsyn.com/android-dev-summit-returns-compose-upgrades-agents-and-performance)
