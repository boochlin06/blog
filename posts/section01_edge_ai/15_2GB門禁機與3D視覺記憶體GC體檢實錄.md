# Android 18 Time-based GC（中）：App 與 JNI 遷移排雷手冊，從 Compose 隱形配置到 2GB 門禁機 184 MiB/s 體檢

> 原文網址：https://boochlin.com/?p=1743
> 發布日期：2026-12-22
> 文章編號：1743

![NO MORE FINALIZERS.](../../assets/images/godfather_timebased_gc_part2_cover.webp)

> **Android 18 Time-based GC 三部曲**：[上篇（原理與 AOSP 17 r2 原始碼）](https://boochlin.com/?p=1736)｜中篇（App／JNI 遷移排雷）｜[下篇（2GB 爛裝置系統重調）](https://boochlin.com/?p=1770)

[上篇](https://boochlin.com/?p=1736)把 AOSP 17 `r2` 原始碼跟公式拆完了，這篇不重推等式，講開發團隊升上去之後實際該動手的 code 跟監控。

先講結論：換成 time-based GC 不用改 manifest 才能跑，但如果你還沿用以前的監控腳本、`System.gc()` 或每幀 `new byte[]` 寫法，高配置期間 ART 會為了省 cpu 主動把 heap 養大，結果舊 bug 炸得更難看。

這篇前段整理所有 Android 團隊都能照抄的四個遷移動作，後段直接把 FunnyVote（Compose）跟 2GB 雙鏡門禁機／3D ToF 專案掃出來的真實修法一次收齊。

![Android 17/18 App & JNI Migration Playbook — 2GB Edge Audit](../../assets/images/timebased_gc_part2_migration_audit_diagram.webp)

## 升上 Android 17／18 前，App 團隊先做的四件事

第一個是全面清掉業務 code 裡的 `System.gc()` 跟 `Runtime.gc()`。

這兩個叫下去會逼 ART 跑超貴的 full compacting GC，直接打亂新制的時間衰減排程；閒置回收現在 ART 自己會做，留在 code 裡只會添亂。我自己在 code review 裡基本上看到就退件。

第二個是拆掉拿 `Runtime.totalMemory()` 跟 `freeMemory()` 猜 GC 時機或決定清快取的舊邏輯，順手改 QA／CI 的警報線。

高負載滑動時看到 `Dalvik Heap Size` 衝高是預期行為，不是 leak。

改盯待機回落。

警報改盯 `Dalvik Heap Private Dirty`、`Native Heap Private Dirty`、`TOTAL PSS` 跟 `/proc/self/status` 的 `VmHWM`（RSS 高水位）。

線上採樣改接 `ProfilingManager` 拉 Perfetto trace 或 heap dump（`fork` + CoW）拆 dominator tree；手動叫起自 API 35 起支援，而自動 OOM 啟動（`TRIGGER_TYPE_OOM`）要到 API 37（Android 17）才開。

第三個是重新稽核 `android:largeHeap="true"`。

沒了 `heapmaxfree` 幫你拉住，高 churn 模組只要掛著 `largeHeap`，就會一路朝 `heapsize` 衝上去，低 ram 裝置很容易整台被 LMKD 殺掉。

第四個是壓低 allocation churn 搭 `ComponentCallbacks2.onTrimMemory()`。

舊制降 churn 只省 GC 次數；新制降 churn 會同時省 GC **跟** 縮小高負載的總 heap 體積，投報率直接翻倍。快取也別靠猜 GC 清，照 Glide／Coil 路數設死 byte 預算、收到系統 trim 訊號就主動放生。

## 案例一：一般 Compose App（FunnyVote）的隱形 churn

我掃了一輪 FunnyVote（以當時 2026-12-22 還沒修前的版本來看），`System.gc()`、`Runtime.gc()`、`totalMemory()`、`freeMemory()` 跟 `largeHeap` 全部 `0` 處。

開 Perfetto 的 ART Allocation Profiling 視角，當時看到三個熱點。

啟動頁直接寫 `Modifier.alpha(alphaAnim.value)`，首頁進度條用 `by animateFloatAsState(...)` 拆包塞進舊版 `LinearProgressIndicator`，動畫期間每一幀都在逼整塊區塊重組、重跑 `String.format`；`HomeViewModel` 搜尋框輸入也沒做 debounce，每打一個字就取消重建 Room `Flow` 再吐一次全新 List，在低階 Android 手機上會多出一堆短命物件給 GC 收。

## 案例二：2GB 雙鏡門禁機與 3D ToF 專案排雷

翻回我自己以前維護過的 2GB 雙鏡門禁機跟 3D ToF 視覺專案，那邊才是重災區。

`System.gc()` 雖然也是 `0` 處，但高頻回呼跟 native 生命週期裡躺了四顆大雷。

先看最誇張的。

### 一、ToF 回呼一進門就無條件 new 三路 byte[]：最高 184.6 MiB/s

最誇張的在某支 ToF 包裝類（暫叫 `ToFCameraSession`）的 `setFrameCallback` 裡面。

還沒檢查 `rgbFrame` 尺寸對不對、也沒管 `irFrame`／`depthFrame` 跟下游 callback 是不是 `null`，就先配置三塊大陣列：

```java
// Before: 還沒做尺寸與 null 防呆，每幀就無條件 new 三路緩衝
camera.setFrameCallback((depthFrame, irFrame, rgbFrame) -> {
    if (rgbFrame == null) return;
    byte[] colorBuffer = new byte[getColorFrameSize()];
    byte[] irBuffer = new byte[getIrFrameSize()];
    byte[] depthBuffer = new byte[getDepthFrameSize()];
    if (getColorFrameSize() != rgbFrame.frameData.remaining()) return;
    // ... 複製給 renderer，後面才判斷 irFrame / depthFrame 是否為 null
});
```

拿類別裡寫死的解析度算一下（RGB888 `3 B/px`、IR／Depth 16-bit 各 `2 B/px`）：`480x640` 時 `color` 是 `921,600 B`，`ir` 跟 `depth` 各 `614,400 B`，單幀 `2,150,400 B`（約 `2.05 MiB`），跑 30fps 就是 **`61.5 MiB/s`**。

切到 `720x1280` 單幀衝到 `6,451,200 B`（約 `6.15 MiB`），30fps 直接變 **`184.6 MiB/s`**。

真的蠻誇張。

就算那幀因為尺寸不符被 early return 丟掉，這幾 MiB 還是照樣配給 GC 撿。

其實我同專案另一支 ToF helper 早就有寫雙佇列緩衝池，只是這支沒跟上而已。把防呆拉到最前面並改成預配置重用就能壓死（下游若跨執行緒非同步消費，記得換 2～3 槽 ring buffer 或 free queue，免得被下一幀蓋掉）。

很單純。

```java
// After: 先擋掉無效幀再重用緩衝區（限單一消費端同步使用）
private byte[] mColorBuffer;
private byte[] mIrBuffer;
private byte[] mDepthBuffer;

camera.setFrameCallback((depthFrame, irFrame, rgbFrame) -> {
    if (rgbFrame == null || rgbFrame.frameData == null) return;
    rgbFrame.frameData.rewind();
    int colorSize = getColorFrameSize();
    if (colorSize != rgbFrame.frameData.remaining()) return;

    if (mColorBuffer == null || mColorBuffer.length != colorSize) {
        mColorBuffer = new byte[colorSize];
    }
    rgbFrame.frameData.get(mColorBuffer);
    renderer.setBuf(camera, mColorBuffer, rgbFrame.width, rgbFrame.height);
    glView.requestRender();

    if (irFrame == null || irFrame.frameData == null
            || depthFrame == null || depthFrame.frameData == null
            || frameCallback == null) return;
    irFrame.frameData.rewind();
    depthFrame.frameData.rewind();
    int depthSize = getDepthFrameSize();
    int irSize = getIrFrameSize();
    if (depthSize != depthFrame.frameData.remaining() || irSize != irFrame.frameData.remaining()) return;

    if (mIrBuffer == null || mIrBuffer.length != irSize) mIrBuffer = new byte[irSize];
    if (mDepthBuffer == null || mDepthBuffer.length != depthSize) mDepthBuffer = new byte[depthSize];
    // 接著記得補上 irFrame.frameData.get(mIrBuffer) 與 depthFrame.frameData.get(mDepthBuffer) 交給下游
});
```

(提醒一下，`rewind()` 會改動傳入 `ByteBuffer` 的 `position`；共用 buffer 的情境要記得保存／還原，或直接改用 Android 14+ 的絕對索引 `get(0, buf)`。)

### 二、7 處有效 finalize()（另有 2 處註解死碼），其中一顆呼叫 Thread.join()

我把整個 App repo 翻完，搜尋到 9 筆 `finalize()` 命中，扣掉 2 處已被註解掉的舊碼，實際還在跑的有 **7 處**。

最刺激的是一支 USB 相機橋接類（暫叫 `UsbCameraBridge`），直接在 `finalize()` 裡這樣收尾：

```java
// Before: 阻塞唯一 FinalizerDaemon 獨木橋，超過 10 秒直接被 Watchdog 砍行程
public void finalize() {
    mRunning = false;
    try {
        mAccessThread.join();
    } catch (InterruptedException e) {
        e.printStackTrace();
    }
    mContext.unregisterReceiver(mUsbReceiver);
}
```

全 app 只有唯一一條 `FinalizerDaemon` 執行緒排隊跑 `finalize()`。

`mAccessThread` 只要卡在 USB I/O 超過 10 秒，`FinalizerWatchdogDaemon` 直接丟 `TimeoutException` 槍斃整個門禁程式。

我看到這段真的笑了。

另一支 `NativeFaceDetector` 則是先 `super.finalize()` 再把 `jniDeInit()` 丟進 executor 非同步跑，順序完全失控。

我自己覺得風險太高，做法就是全部拔掉 `finalize()`，改實作 `AutoCloseable` 配 `AtomicBoolean` 冪等防重入（API 33+ 若真需安全網，改用公開的 `java.lang.ref.Cleaner`；`NativeAllocationRegistry` 屬非公開 API，一般 app 編譯不到，別硬寫）：

```java
// After: 顯式生命週期 + AtomicBoolean 冪等關閉 + volatile / self-join 防護
public final class UsbCameraBridge implements AutoCloseable {
    private final AtomicBoolean closed = new AtomicBoolean(false);
    private volatile boolean running = true;
    private volatile Thread accessThread;
    private final Context appContext;
    private final BroadcastReceiver usbReceiver;

    @Override
    public void close() {
        if (!closed.compareAndSet(false, true)) return;
        running = false;
        Thread worker = accessThread;
        if (worker != null && Thread.currentThread() != worker) {
            // 若底層持有 UsbDeviceConnection，記得先 close() 喚醒阻塞 I/O
            worker.interrupt();
            try {
                worker.join(2000L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        // 注意別在主執行緒呼叫 close() 避免卡畫面；若 worker.isAlive() 仍為 true，需視情況延後 teardown
        try {
            appContext.unregisterReceiver(usbReceiver);
        } catch (IllegalArgumentException ignored) {
            // 尚未註冊或已解除註冊時忽略
        }
    }
}
```

(記得 `appContext` 存 `getApplicationContext()`，別不小心捏住 Activity。)

### 三、OpenCV Mat 漏釋放＋R/B 色頻算反

另一組問題在影像分析器裡。`color2bmp()` 上游把四種來源全轉成 **BGRA** 後直接丟進期待 RGBA 的 `Utils.matToBitmap()`，同時每次覆蓋 `submat(...)` 卻沒放掉舊 `Mat`；`isDark()` 則漏呼叫 `greyMat.release()`，還把 `Utils.bitmapToMat` 輸出的 RGBA 錯當成 BGR 轉灰階，連 R 跟 B 權重都反了。

(同一個檔案我倒是有記得寫 `irMat.release()`，結果這兩個地方就這樣漏在那邊。)

```java
// Before: submat 與 greyMat 漏放；mRotateMat 上游其實轉成 BGRA，isDark 又誤用 COLOR_BGR2GRAY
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
    colorMat.release();
    return avgGray < 120;
}
```

改成欄位重用搭 `try / finally`，順手把色頻常數修回來（`color2bmp()` 上游轉色也要同步從 `COLOR_*2BGRA` 改 `RGBA`，3 參數重載裡的 `COLOR_BGRA2GRAY` 一併改 `COLOR_RGBA2GRAY`；限單執行緒呼叫，元件銷毀時統一呼叫 `release()`）：

```java
// After: submat 用完立刻放掉，固定欄位重用並更正為 COLOR_RGBA2GRAY
public Bitmap color2bmp(byte[] color, int rotate) {
    // ... (上游 mSrcColorType 須同步轉為 RGBA)
    Mat cropped = mRotateMat.submat(startY, endY, startX, endX);
    try {
        Utils.matToBitmap(cropped, mRgbBitmap);
    } finally {
        cropped.release();
    }
    return mRgbBitmap;
}

public boolean isDark(Bitmap bmp) {
    Utils.bitmapToMat(bmp, mColorMat);
    Imgproc.cvtColor(mColorMat, mGreyMat, Imgproc.COLOR_RGBA2GRAY);
    return (int) Core.mean(mGreyMat).val[0] < 120;
}

public void release() {
    mColorMat.release();
    mGreyMat.release();
}
```

(順帶記一下，這包專案實際編譯的 OpenCV `4.4.0` `Mat.java` 有覆寫 `finalize()`；就算這裡手動 `release()` 了 native buffer，每次 `submat()` 還是會配出一個帶 `FinalizerReference` 的 Java wrapper，高頻管線要盯緊 HPROF。)

### 四、另外幾個順手熱點

環境光判斷 `shouldTurnOnLight` 每跑一次就 `new short[ir.length / 2]` 配 `ByteBuffer.wrap(ir)`，`640x480` 16-bit 單次 **`600 KiB`**，30fps 等於 **`17.6 MiB/s`**；原始碼明確是 little-endian 無號值，迴圈改 `i += 2`（防奇數長度 `i + 1 < ir.length`）直接 `(ir[i] & 0xff) | ((ir[i + 1] & 0xff) << 8)` 原地算，配置直接歸零（註：這段屬未呼叫遺留碼，線上目前改走 `shouldTurnOnLightMk1()`）。

`Nv21Converter.yuvImage2Bitmap()` 把 NV21 壓品質 `100` JPEG 再 `decodeByteArray` 解回 `ARGB_8888`，還殘留一段沒用到的 `inJustDecodeBounds` 死變數（目前也已無內部呼叫端）；有 OpenCV 就直接用預配置 NV21 `Mat`（高度 `height + height / 2`、需偶數高）做 `COLOR_YUV2RGBA_NV21` 省掉整套編解碼。

超繞。

此外主 App 跟註冊 App 的 manifest 都還開著 `android:largeHeap="true"`，`onLowMemory()` 與 `onTrimMemory()` 卻只寫了一行 `Log.d` 啥都沒清；還有個 ToF 範例 Activity 單次瞬時配破 `12.5 MiB`（`640x480` 實算 `13.78 MiB` 起跳），千萬別給下游照抄。

## 驗收四關

改完別只看 unit test 綠燈，我會拿實機（實體 Pixel Android 17，或 Android 18 Beta 實機／模擬器）照四關驗收。

先開 Perfetto 勾 `dalvik`＋ART Allocation Profiling，確認配置率砍掉 80% 以上。

接著跑 2 小時跟 720 小時工控壓力測試，定時拍 `dumpsys meminfo <pkg>`，盯 `Dalvik Heap Private Dirty`、`Native Heap Private Dirty`、`Graphics` 斜率貼近 `0`。

跑滿 1 小時抓一份 HPROF，確認 `FinalizerReference` 維持低水位，裡面不再躺任何相機包裝物件或 `Mat`。

最後 KPI 死守 `0` 次 `FinalizerWatchdogDaemon` `TimeoutException`、`0` 次 OOM、`0` 次 LMKD kill。

沒過就繼續查。

App 跟 JNI 擦乾淨了，系統層怎麼對付 2GB DMA 釘死造成的分母失真跟 ZRAM／LMKD 連動，就接著看[下篇](https://boochlin.com/?p=1770)。

> **Android 18 Time-based GC 三部曲**：[上篇（原理與 AOSP 17 r2 原始碼）](https://boochlin.com/?p=1736)｜中篇（App／JNI 遷移排雷）｜[下篇（2GB 爛裝置系統重調）](https://boochlin.com/?p=1770)

## 參考資料

- [How it works: time-based garbage collection triggering (Android Developers Blog)](https://developer.android.com/blog/posts/time-based-garbage-collection-triggering)
- [Overview of memory management & ProfilingManager (Android Developers)](https://developer.android.com/topic/performance/memory-overview)
- [Android 18 Time-based GC（上）：翻完 AOSP 17 r2 原始碼，把面積公式、Native 盲區跟跨 Runtime 權衡一次看透](https://boochlin.com/?p=1736)
- [Android 爛裝置想跑人臉辨識 番外二 – Time-based GC 廢掉四顆舊參數之後，2GB 門禁機要怎麼重調才更耐操](https://boochlin.com/?p=1770)
- [Android 爛裝置想跑人臉辨識 – GC Thrashing 思路補充](https://boochlin.com/?p=933)
- [Android 爛裝置想跑人臉辨識6 – 三路高頻影像流零複製：三倍蓋亞，趕快 GC](https://boochlin.com/?p=912)
