# Android 18 不再吃 heaptargetutilization：Time-based GC 怎麼算，順便拿自己舊專案掃了一輪

> 原文網址：https://boochlin.com/?p=1736
> 發布日期：2026-12-27
> 文章編號：1736

![TIME-BASED GC — NO MORE HEAP KNOBS](../../assets/images/time_based_gc_cover.webp)

以前在 2GB ram 的 android 門禁機上跟 OOM 搏鬥時，我最不想碰的其實不是 JNI，是 `dalvik.vm.heap*` 那一排參數。

改過一次就知道有多痛苦。

以前舊制叫做 utilization-based GC triggering，ART 要猜啥時候該收垃圾，得同時看 `heaptargetutilization`、`heapminfree`、`heapmaxfree`、`heapstartsize`、`heapgrowthlimit`、`heapsize`，還要再加一個 `foreground-heap-growth-multiplier`。

重點是這些旋鈕彼此打架，還很反直覺。

舉個超容易踩坑的例子。

大家常以為 `foreground-heap-growth-multiplier` 預設設成 `2`，前景就是乘以兩倍。實際上 ART 的算式是 `delta = delta * (1 + foreground-heap-growth-multiplier)`，設 `2` 是直接乘 `3` 倍。所以如果 `heapmaxfree` 設 `32m`，前景 app 實際容忍的不可達物件上限其實跑到 `96 MB`，原本設 `0.5` 的 `heaptargetutilization` 算下來也比較接近 30% 使用率，根本不是你想的那個一半。

超容易誤會。

更荒謬的是，在 2GB 跟 6GB 裝置的預設值下，`heaptargetutilization` 實際管得到的區間大概只佔 live heap 範圍的 10%，剩下時間幾乎都是 `heapminfree`（預設 2GB 是 512 KB、6GB 是 8 MB）跟 `heapmaxfree` 在硬控場。

我自己以前調門禁機的時候，也是只能看著 log 慢慢試，沒辦法靠直覺猜到剛剛好。

## 舊制還有兩個先天盲點

除了參數難調，舊的 utilization-based 策略還有兩個結構性的問題。

第一個是跨 process 的投資報酬率完全失衡。假設有兩個 app 同時在跑，一個是 live heap 很小、但配置速度超快的 app，它會一直跑 GC 卻只留一點點垃圾；另一個是 live heap 很大、但配置很慢的 app，它幾乎不怎麼 GC，卻長期佔著一大塊還沒收掉的死物件。

這就很怪。

同樣一份裝置記憶體，花一堆 cpu 去壓小其中一個、卻放任另一個佔滿空間，明顯不划算。

第二個是閒置 app 不會主動收垃圾。如果一個背景 service 突然處理完一波請求，分配了一堆暫時物件，結果剛好停在 `target_footprint` 下面一點點，舊制只會在下次 allocation 撞線時才啟動檢查，那堆死物件就會一直躺在那邊，直到下次又有請求進來才有機會被清掉。

(早期不少人都會偷塞 `System.gc()` 想要手動叫醒它，說真的這種寫法幾乎都是幫倒忙。)

## Android 17 / 18 的 Time-based GC 怎麼算

![Utilization-Based vs. Time-Based GC (Android 18) comparison diagram](../../assets/images/time_based_gc_mechanism_diagram.webp)

所以 Google 在 ART 裡換了一套思路，叫做 time-based garbage collection triggering。

這套機制已經在 Android 17 加進 ART 當作 OEM 選配（Pixel 實機的 Android 17 有開，模擬器還沒開），計畫在 Android 18 預設全面開啟，而且不管你的 `targetSdk` 設多少都會套用。Android 17 以下的舊裝置不受影響。

Pixel 跑 Android 17 Beta 的實測結果還蠻有感的：系統花在壓縮非活躍記憶體的 cpu 時間變少了，ram 比較小的裝置 LMK 殺 app 次數跟冷啟動次數也跟著下降，記憶體最吃緊的那批機器 UI 順暢度還有提升。

怎麼做到的？

參數直接砍到只剩 `heapsize` 跟 `heapgrowthlimit` 兩個上限（主要拿來防 memory leak 一路長到炸穿整台機器），剩下的全部交給時間跟配置量自己取得平衡。

核心概念就一條等式：讓「GC 吃掉單顆 cpu 時間的比例」等於「不可達物件佔整機記憶體的比例」。

```text
cpu_cost_of_gc / time_since_gc = bytes_allocated_since_gc / total_device_memory
```

把這條式子想像成記憶體隨時間長高的一塊三角形面積。

底是距離上次 GC 經過的時間 `time_since_gc`，高是這段期間新配置出來的空間 `bytes_allocated_since_gc`，面積就是 `0.5 * time_since_gc * bytes_allocated_since_gc`。只要整理一下上面那條等式，就會算出一個固定的門檻值：

```text
threshold = 0.5 * cpu_cost_of_gc * total_device_memory
```

拿官方這組數字自己驗算一下最直觀。如果一次 GC 大概吃 `200 ms` cpu、每 `30` 秒跑一次，算下來約佔單顆 cpu 的 `0.67%`；同時如果這台 `8 GB` 裝置的 app live heap 是 `100 MB`、max heap 是 `160 MB`，那多出來的 `60 MB` 死物件就佔了整機記憶體的 `0.73%`。這時 `0.67%` 略小於 `0.73%`，time-based triggering 就會把回收時機稍微往前拉一點，讓兩邊平衡在大約 `0.7%` cpu 跟 `0.7%` 記憶體附近。

這樣有個很大的好處，它其實吃進了瀏覽器研究（Marisa Kirisame 等人）推導出來的 square-root heap limit 概念。未來手機 cpu 變快、ram 變大，ART 會自己跟著縮放，OEM 不用每隔兩年又重調一組神奇數字，也不需要特別幫冷啟動第一次 GC 寫特例。

那如果 app 突然停下來不動了呢？

這就是 pure time triggering 的場。ART 會在 `HeapTaskDaemon` 裡掛一個 `threshold check task`（在 Perfetto 打開 `dalvik` tag 就能直接看到）。如果一直沒新配置，時間到了門檻線自己往下降，還是會把 GC 叫起來，不會再像以前那樣把一堆垃圾抱到天荒地老。

而且為了避免每次 allocation 都搶鎖去重排這個 task，ART 會故意先把檢查點排得比實際時間早一點；等 task 跑起來發現沒啥新配置，再把自己往後推到準確時間就好。

很聰明。

## 我最在意的那一塊：Native allocation 也能跑 young GC 了

以前做 2GB 門禁機專案時，我補寫過一篇聊 GC thrashing 跟 `NativeAllocationRegistry`／`finalize()` 的筆記（文末有連結），那時候最煩的就是 Java wrapper 綁著一堆 C++ native 記憶體，一超標就逼 ART 跳出來做回收。

在舊制裡，只要是因為 native allocation 引起的回收，ART 幾乎是一律給你跑 full GC，掃完整個 java heap。

換成 time-based triggering 之後，ART（`art/runtime/native_gc_triggering.md`）會分開追蹤 managed heap 跟 native heap 的門檻進度。等到下次有被註冊的 native allocation 進來通知 ART，只要兩邊進度加起來超過門檻就會開始回收（平常純粹配置一般 Java 物件或純時間到達時，不會把 native 進度算進去）。

這改動蠻大的。

更棒的是，現在連 native allocation 引起的 GC 都可以挑 throughput 比較高的 young collection 來跑，不用每次都把整個 heap 重掃一遍。只要 young GC 還算快、收得夠乾淨，ART 就會優先選它，壓不住才升級成 full GC。

## 官方給的三件事，拿自己的舊專案掃了一輪

說到底，不管底層怎麼換算法，開發者要顧的還是那三件事：砍掉無謂的 allocation churn（用 Perfetto 的 ART Allocation Profiling 抓）、別在業務 code 裡亂叫 `System.gc()` 或 `Runtime.gc()`（那會強制跑超貴的 full compacting GC，直接破壞排程平衡）、也別再拿 `Runtime.totalMemory()` 或 `Runtime.freeMemory()` 猜下次 GC 啥時候來。

（在 time-based 機制下，`Runtime.totalMemory()` 反映的已經是 growth limit 而不是 target footprint，不過跟 `freeMemory()` 相減用來估目前 live allocated memory 還是可以的。）

手邊剛好有幾個自己寫過跟維護過的專案，就照這三條直接掃了一次。

先看開源的 FunnyVote（Kotlin + Compose）。

`System.gc()`、`Runtime.gc()`、`totalMemory()`、`freeMemory()` 跟 `largeHeap` 全部 `0` 處，算是有乖。但換個角度找 allocation churn，還是有幾個會默默洗版的地方，像是啟動頁直接寫 `Modifier.alpha(alphaAnim.value)`，還有首頁列表進度條用 `by animateFloatAsState(...)` 拆包再丟給舊版 `LinearProgressIndicator(progress = animatedRatio)`，動畫跑的時候每幀都在逼整個區塊重組、重跑 `String.format`。

另外 `HomeViewModel` 的搜尋框輸入也沒做 debounce，每打一個字就取消重建 Room `Flow` 再吐一次新的 List。

再來翻以前寫的 2GB 門禁機跟 3D ToF 視覺專案。

那邊才是重災區。

這兩包倒也沒有手動亂叫 `System.gc()`，但 `android:largeHeap="true"` 還掛在 manifest 上（以後只剩 `heapsize` 跟 `heapgrowthlimit` 能踩煞車，這格真的要看緊）。更麻煩的是高頻影像迴圈裡的兩個壞習慣：一堆舊的相機與模型 wrapper 還在靠 `finalize()` 釋放 native 資源，以及 OpenCV `Mat` 漏呼叫 `release()`。

像下面這種寫法，在分析每一幀的 code 裡超容易順手寫出來：

```java
// Before: 每次分析都覆蓋欄位或 new 新 Mat，舊的 native 記憶體只能等 GC 走 finalize() 撿屍
public Bitmap color2bmp(byte[] color, int rotate) {
    // ...
    croppedBgra = mRotateMat.submat(startY, endY, startX, endX);
    Utils.matToBitmap(croppedBgra, mRgbBitmap);
    return mRgbBitmap;
}

public boolean isDark(Bitmap bmp) {
    Mat colorMat = new Mat();
    Utils.bitmapToMat(bmp, colorMat);
    greyMat = new Mat();
    Imgproc.cvtColor(colorMat, greyMat, Imgproc.COLOR_BGR2GRAY);
    int avgGray = (int) Core.mean(greyMat).val[0];
    colorMat.release(); // 只放了 colorMat，greyMat 直接漏掉
    return avgGray < 120;
}
```

同一個檔案的另一個方法我倒是有記得寫 `irMat.release()`，結果這兩個地方就這樣漏在那邊。在 30fps 的影像管線裡，每幀漏一個 `Mat` 就是把回收責任整個甩回給 native GC。

改成重用欄位搭 `try / finally`，直接把這個洞補起來：

```java
// After: submat 用完立刻 release，灰階 Mat 與 colorMat 固定欄位重用（元件銷毀時統一 release()，且限單執行緒呼叫）
public Bitmap color2bmp(byte[] color, int rotate) {
    // ...
    Mat cropped = mRotateMat.submat(startY, endY, startX, endX);
    try {
        Utils.matToBitmap(cropped, mRgbBitmap);
    } finally {
        cropped.release();
    }
    return mRgbBitmap;
}

public boolean isDark(Bitmap bmp) {
    Utils.bitmapToMat(bmp, mColorMat); // 輸出為 RGBA，mColorMat 與 mGreyMat 在 release() 一併釋放
    Imgproc.cvtColor(mColorMat, mGreyMat, Imgproc.COLOR_RGBA2GRAY); // 原碼誤用 COLOR_BGR2GRAY，順手更正
    int avgGray = (int) Core.mean(mGreyMat).val[0];
    return avgGray < 120;
}

public void release() {
    mColorMat.release();
    mGreyMat.release();
}
```

同一批掃描也抓到幾個吃爆配置量的熱點。有個判斷環境光的函式每跑一次就 `new short[ir.length / 2]` 配 `ByteBuffer.wrap(ir)`（這個專案的 IR 幀是 640x480，16-bit 轉成 `short[]` 單次就是大約 600 KB）；還有舊版 NV21 轉 Bitmap 工具函式先把整張圖壓成 JPEG 再 `decodeByteArray` 解回 `ARGB_8888`；另外在一個 ToF 範例 Activity 裡，按一次計算同時 new 出多組 `byte[]`、`float[width*height*4]`、`int[]` 跟四張 `Bitmap.createBitmap(...)`，單次瞬時配置就破 12 MB。

這些東西在舊制下只會看到 GC 次數飆高；換到 Android 18 的 time-based GC 之後，如果你還是狂配大物件，ART 為了幫你省 cpu 反而會在高配置期間把 heap 撐大，結果整體記憶體水位更難看，反過來說只要把 churn 砍掉，在 time-based 機制下不只 GC 變少，heap 使用率還會拉高、總 heap 體積也會自動縮下來。

(如果想現在就實測，記得要拿裝 Android 17 的 Pixel 實機，或是直接開 Android 18 Beta，別開 Android 17 模擬器，模擬器裡還沒打開這個功能。)

反正先把這批舊坑填完再說。

## 參考資料

- [How it works: time-based garbage collection triggering (Android Developers Blog)](https://developer.android.com/blog/posts/time-based-garbage-collection-triggering)
- [Android 爛裝置想跑人臉辨識 – GC Thrashing 思路補充](https://boochlin.com/?p=933)
- [Android 爛裝置想跑人臉辨識5 – GC 是唯一會關心你 OOM 的好人](https://boochlin.com/?p=453)
