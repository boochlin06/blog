# 翻開以前寫的 2GB 門禁機專案做體檢：finalize() 裡寫 Thread.join()，每幀還在狂 new 6MB 陣列

> 原文網址：https://boochlin.com/?p=1743
> 發布日期：2026-12-27
> 文章編號：1743

![184 MB/S CHURN — 2GB EDGE AUDIT](../../assets/images/edge_camera_memory_audit_cover.webp)

前一篇寫完 Android 18 的 time-based GC 之後，手癢順便把以前維護過的 2GB ram 雙鏡頭門禁機跟 3D ToF 視覺專案整個翻出來掃了一輪。

不翻還好，一翻蠻精彩的。

先講好消息：`System.gc()`、`Runtime.gc()`、`Runtime.totalMemory()`、`freeMemory()` 這些危險 API 全部 `0` 處，這點當年倒是有守住。

但壞消息都在高頻影像回呼跟 native 生命週期裡面。以前在舊制 GC 上只覺得偶爾掉幀、跑久了會頓，換到 Android 18 的 time-based GC 之後，那些狂配大物件的寫法反而會讓 ART 為了省 cpu 主動把 heap 撐大，在 2GB 的工控板子上更容易把頁快取吃乾。

底下把這輪抓出來最痛的幾個坑記下來。

![2GB Edge Camera: Failure Chain vs. Fixed Pipeline](../../assets/images/edge_camera_gc_failure_chain.webp)

## 回呼一進門就無條件 new 三路 byte[]：最高 184.6 MB/s

最誇張的一顆炸彈在某支 ToF 相機包裝類（暫叫它 `ToFCameraSession`）的 `setFrameCallback` 裡面。

真的誇張。

原本的邏輯長這樣，一進回呼還沒檢查 `rgbFrame` 尺寸對不對、也沒檢查 `irFrame` / `depthFrame` 跟下游 callback 是不是 `null`，就先直接配置三塊大陣列：

```java
// Before: 還沒做尺寸與 null 防呆，每幀就無條件 new 三路緩衝
camera.setFrameCallback((depthFrame, irFrame, rgbFrame) -> {
    if (rgbFrame == null) return;
    byte[] colorBuffer = new byte[getColorFrameSize()];
    byte[] irBuffer = new byte[getIrFrameSize()];
    byte[] depthBuffer = new byte[getDepthFrameSize()];
    if (getColorFrameSize() != rgbFrame.frameData.remaining()) return;
    // ... 複製給 renderer，後面才判斷 irFrame/depthFrame 是否為 null
});
```

照這個類別裡實際寫死的解析度算一下就嚇到了。

預設 `480x640` 的時候，`color` 是 `480 * 640 * 3 = 921,600 B`，`ir` 跟 `depth` 各是 `480 * 640 * 2 = 614,400 B`，單幀加起來就是 `2,150,400 B`（約 `2.05 MB`），跑 30fps 等於每秒 `61.5 MB/s` 在垃圾場進出。

如果是切到 `720x1280` 那檔，單幀直接衝到 `6.15 MB`，30fps 就是 **`184.6 MB/s`** 的 allocation churn。就算那幀最後因為尺寸不符被 early return 丟掉，這幾 MB 還是照樣配出來給 GC 撿。

其實同專案另一支 ToF helper 早就有寫雙佇列緩衝池（`mFreeRawQueue` / `mRawQueue`），只是這支沒跟上而已。

修法不難，把所有 `null` 跟尺寸檢查拉到最前面，緩衝區改成預配置重用（如果下游會跨執行緒非同步消費，記得換成 2~3 槽的 ring buffer 或 free queue 交接，避免資料被下一幀蓋掉）：

```java
// After: 先擋掉無效幀，再重用緩衝區（限單一消費端同步使用；非同步下游改用固定容量佇列池）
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
    // 接著再複製進 mIrBuffer / mDepthBuffer 交給下游
});
```

## 9 處 finalize()，其中一顆直接叫了 Thread.join()

翻完整個 repo 才發現，總共有 **9 處** 類別還在覆寫已經被棄用的 `finalize()`（涵蓋相機包裝類、USB 連線橋接與臉部／行人偵測 JNI wrapper）。

最讓我頭皮發麻的不是數量，是裡面的寫法。

有一支 USB 相機連線橋接類（暫叫 `UsbCameraBridge`），直接在 `finalize()` 裡這樣收尾：

```java
// Before: 阻塞整個 FinalizerDaemon 獨木橋，I/O 卡住超過 10 秒直接被 Watchdog 槍斃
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

全 App 只有唯一一條 `FinalizerDaemon` 執行緒在序列處理所有物件的 `finalize()`。

只要那條 `mAccessThread` 卡在 USB I/O 沒及時退出來，`mAccessThread.join()` 就會把整個行程的 `FinalizerDaemon` 卡死，超過 10 秒 `FinalizerWatchdogDaemon` 直接丟出 `TimeoutException`，當場把整個門禁 App 砍掉。

我看到這段真的笑了。

還有一支人臉偵測 wrapper（暫叫 `NativeFaceDetector`）更妙：它先呼叫 `super.finalize()`，再把 `jniDeInit()` 丟進 `mExecutor.execute(...)` 非同步執行，釋放順序跟完成時機根本沒辦法保證。

我個人覺得這風險太高了，所以所有持有執行緒、BroadcastReceiver 或 JNI 指標的類別我都會把 `finalize()` 拔掉，改實作 `AutoCloseable` 配 `AtomicBoolean` 保證冪等關閉；底層真有 native 指標需要安全網，API 33+ 可改用公開的 `java.lang.ref.Cleaner`（更舊版本則走顯式 `close()` 或自建 `ReferenceQueue`），徹底避開 `FinalizerDaemon` 的獨木橋（附帶一提，`NativeAllocationRegistry` 屬非公開 API，一般 App 編譯不到，別直接寫死在專案裡）：

```java
// After: 顯式生命週期 + AtomicBoolean 冪等防重入 + volatile/self-join 防護，拔掉 finalize()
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
            try {
                worker.join(2000L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        try {
            appContext.unregisterReceiver(usbReceiver);
        } catch (IllegalArgumentException ignored) {
            // 尚未註冊或已解除註冊時忽略
        }
    }
}
```

(至於 `appContext` 要存 `getApplicationContext()` 而不是 Activity，這不用多提醒了吧。)

## 其他四個很容易順手漏掉的坑

除了上面兩顆 P0，同一批掃描還順手揪出四個值得一起記下來的實戰問題。

第一個是 OpenCV `Mat` 漏釋放跟色頻錯位（詳細 before/after 我上一篇有貼過，這邊不重貼）。某支影像分析器 `FrameAnalyzer` 在 `color2bmp` 每次把 `mRotateMat.submat(...)` 覆蓋寫進欄位卻沒呼叫 `release()`，同檔 `isDark()` 則每次 `greyMat = new Mat()` 只放掉了 `colorMat`。

還順手抓到一個錯。`Utils.bitmapToMat` 輸出是 RGBA，原本寫 `Imgproc.COLOR_BGR2GRAY` 連 R 跟 B 的權重都算反了，這次剛好一起修回來。

第二個是判斷環境光的 `shouldTurnOnLight`，每跑一次就 `new short[ir.length / 2]` 配一個 `ByteBuffer.wrap(ir)`。這個專案 IR 幀寫死 `640x480`（16-bit），換算一次大約 `600 KiB`，跑 30fps 等於每秒約 `17.6 MiB/s` 白白丟給 GC。

其實改成成員欄位重用就好，若確認來源是 little-endian 原始 IR 流且迴圈步長 `i += 2`，也可以直接用 `(ir[i] & 0xff) | ((ir[i + 1] & 0xff) << 8)` 原地算差值，配置量直接歸零。

第三個是一支舊的 `Nv21Converter.yuvImage2Bitmap()`。它把 NV21 包成 `YuvImage` 壓成品質 `100` 的 JPEG 寫進 `ByteArrayOutputStream`，再 `baos.toByteArray()` 複製一次，最後 `BitmapFactory.decodeByteArray` 解回 `ARGB_8888`，中間還留著一段設了 `inJustDecodeBounds = true` 卻根本沒用到的死變數。

超繞。

有導入 OpenCV 的話，直接用預配置 `Mat` 做 `COLOR_YUV2RGBA_NV21` 搭重用 `Bitmap` 就好，省掉整組 JPEG 編解碼。

第四個則是資源防線沒接上。主 App 跟另一支人臉註冊 App 的 manifest 都還開著 `android:largeHeap="true"`，而且 `EdgeVisionApp` 裡的 `onLowMemory()` 跟 `onTrimMemory(int level)` 完全只寫了一行 `Log.d`，啥快取都沒清。

等到 Android 18 只剩 `heapsize` 跟 `heapgrowthlimit` 兩個上限護欄時，開著 `largeHeap` 等於把安全氣囊拔掉一半。

還有一個 ToF 範例 Activity 每次執行同時配置多組 `byte[]`、`float[640*480*4]`、`int[]` 跟 4 張 `Bitmap.createBitmap(...)`，單次吃破 `12.5 MB`。

這千萬別給下游照抄。

## 修完之後，怎麼驗收才算數

這種底層修改絕對不能只看 unit test 變綠就收工，我自己會盯四件事。

第一件事是先開 Perfetto（記得勾 `dalvik` tag）跑一段穩定辨識流程，對比修改前後 ART Allocation Profiling 的 `MB/s` 配置率（目標直接壓低 80% 以上），順便看 `HeapTaskDaemon` 裡有沒有異常高頻 GC 跟 `threshold check task` 抖動。

再來拉 2 小時跟 720 小時工控壓力測試，定時拍 `adb shell dumpsys meminfo <pkg>`，把 `Native Heap`、`Graphics` 跟 `Java Heap` 三條 PSS 曲線拉出來看，回歸斜率得貼近 `0`。

另外我會抓一份跑滿 1 小時後的 HPROF，確定 `java.lang.ref.FinalizerReference` 佇列維持低水位，裡面不再躺著任何 `Mat`、相機實例或偵測器 wrapper。

最後 KPI 很死：`0` 次 `FinalizerWatchdogDaemon` 的 `TimeoutException`、`0` 次 OOM crash、`0` 次 LMKD kill。

沒過就繼續查。

## 參考資料

- [How it works: time-based garbage collection triggering (Android Developers Blog)](https://developer.android.com/blog/posts/time-based-garbage-collection-triggering)
- [Android 18 不再吃 heaptargetutilization：Time-based GC 怎麼算，順便拿自己舊專案掃了一輪](https://boochlin.com/?p=1736)
- [Android 爛裝置想跑人臉辨識 – GC Thrashing 思路補充](https://boochlin.com/?p=933)
- [Android 爛裝置想跑人臉辨識5 – GC 是唯一會關心你 OOM 的好人](https://boochlin.com/?p=453)
