# Android 爛裝置想跑人臉辨識5 – GC 是唯一會關心你 OOM 的好人

> 原文網址：https://boochlin.com/?p=453
> 發布日期：2025-06-10
> 文章編號：453

---

每個在 android 裝置上跑高負載應用的人，大概都跟 OOM 打過交道，不如說我自己從第一年工作開始根本每天照三餐處理這問題。到了這台低階的 Qualcomm QM215 配 2GB ram 的板子上，在被 lmkd 砍掉之前，剩下的大概就是盯著 GC 調了。

## 先看懂這兩行 GC log

下面兩行是我在這台板子上最常看到、也一直在處理的 GC log

```text
com.edge.ai I/com.edge.ai: NativeAlloc concurrent copying GC freed 111541(2850KB) AllocSpace objects, 15(19MB) LOS objects, 10% free, 67MB/75MB, paused 337us total 396.170ms

com.edge.ai I/com.edge.ai: Background concurrent copying GC freed 138625(3293KB) AllocSpace objects, 3(14MB) LOS objects, 10% free, 67MB/75MB, paused 1.042ms total 410.415ms
```

它的格式基本上固定長這樣

```text
<GC_Reason> <GC_Name> <Objects_freed>(<Size_freed>) AllocSpace Objects, <Large_objects_freed>(<Large_object_size_freed>) LOS objects, <Heap_stats>, <Pause_time>
```

我自己最常看的是最前面的 `GC_Reason`，翻一下 AOSP 原始碼就能看到 ART 是怎麼分的

```cpp
// What caused the GC?
enum GcCause {
  // GC triggered by a failed allocation. Thread doing allocation is blocked waiting for GC before retrying allocation.
  kGcCauseForAlloc,
  // A background GC trying to ensure there is free memory ahead of allocations.
  kGcCauseBackground,
  // GC triggered for a native allocation when NativeAllocationGcWatermark is exceeded.
  kGcCauseForNativeAlloc,
  // ... 其他平常比較少碰到的原因就先略過
};
```

GC 基礎原理網路上文章已經一堆我就不重抄了，這邊直接看實機上最常出現的那兩種。

第一個是 `kGcCauseForAlloc`，對應 log 裡的 `GC for alloc`，基本上就是程式裡想 new 一個物件結果 heap 空間不夠(常見於突然要一塊大物件或是記憶體碎片太多拿不到連續空間)，被迫現場停下來等 GC 回收完才能繼續跑。這種會直接 block 住 thread，體感就是畫面突然卡一下，出現太頻繁代表系統記憶體已經很吃緊了。

第二個是 `kGcCauseBackground`，對應 `Background concurrent` 或 `GC background`，是系統看 heap 壓力差不多快到了，趁記憶體還撐得住的時候主動在背景做預防性回收，非同步執行不會卡住主 thread，也能順便降低後面碰到 `for alloc` 的機率。

這種最健康。

## 把急診變健檢，順便把重活往 native 丟

這台機器 camera stream 一直進資料、AI model 一直跑推論，不可能有停止 GC 的一天。

所以目標訂得很實際：盡量把 `kGcCauseForAlloc` 壓成 `kGcCauseBackground`，然後再把 `kGcCauseBackground` 的頻率往下壓。

第一個做法聽起來像廢話但最有用，別在瞬間 new 一堆小物件或超大物件，讓臨時記憶體壓力平緩一點，背景 GC 才來得及提前清掉，不要拖到 blocking thread 才在那邊救火。

更乾脆的做法，直接別在 java heap 裡面 new 物件。

先別覺得我在講幹話，早期要突破 android app heap 上限最常見的套路就是把吃記憶體的操作全丟進 native 層用 C++ 處理，也就是所謂的牽線木偶，連 google 自己在 `Bitmap` 上也是這麼玩的。只要扯到 camera 資料處理、OpenCV 圖像處理或是 AI model inference(像 TensorRT、TFLite)，放 native 層用 C++ 跑一定比較快。

整條 pipeline 跑起來大概就長這樣：

```text
Camera -> YUV -> JNI -> Model 推論 -> JNI 回傳 -> Overlay 顯示
```

這邊的資源優先權抓得很清楚，native 記憶體需求大於 java heap 需求，前景辨識主程式的需求大於背景那些系統跟 Launcher，順便把 GC 次數跟開銷壓下來。

![](https://boochlin.com/wp-content/uploads/2025/06/Android-記憶體調教.png)

## Framework 層 Dalvik/ART VM 參數怎麼調

講到改 framework 參數我每次寫起來都覺得頭很痛，因為這塊完全沒有標準答案，一定要多方實測。

下面是針對這台爛板子做的設定跟取捨：

```ini
# 正常 app 能使用的 heap 上限，調低去壓制其他 app 用量
dalvik.vm.heapgrowthlimit=160m
# android:largeHeap="true" 的上限，不需要 512m，往下壓
dalvik.vm.heapsize=256m
```

調低這兩個數值的原因很單純，主程式都在 native 層跑，根本用不到 largeHeap，把 `heapsize` 壓到 `256m` 可以卡住其他有開 `android:largeHeap="true"` 的 app 不要亂吃 java heap，幫整體系統多留一點空間。`heapgrowthlimit` 也可以跟著往下調，不過這格要顧到系統穩定性，建議還是對照 vendor 給的 low memory 設定慢慢試。

接著是控制 GC 節奏的三個參數：

```ini
# 建議提高
dalvik.vm.heapmaxfree=16m
# 建議提高
dalvik.vm.heapminfree=8m
# 或 0.65，建議降低
dalvik.vm.heaptargetutilization=0.7
```

正常來講給的 heap 資源已經很少了，很容易一直觸發 GC，每次 GC 又都在吃 cpu，不太想看到記憶體曲線長得像鋸齒一樣上下狂跳，所以適度把緩衝拉高一點，降低回收次數、讓每次回收的量多一點。不過只要有跑 CV 處理，cpu 使用率平常就已經掛在 70% 到 80% 了，把 heap 緩衝拉高之後會不會反過來擠壓到系統其他空間，害 zram 為了清出緩衝開始高速壓縮解壓，最後冒出一些莫名其妙的 ANR，這個就一定要一起評估。

老實說這沒捷徑。

只能靠實測慢慢抓平衡。

最後一個是冷啟動：

```ini
# 減少初始 heap，避免冷啟動大 GC
dalvik.vm.heapstartsize=8m
```

這種門禁機根本不會有人在那邊切來切去，也不追求多快的冷啟速度，初始 heap 從 `8m` 小小開始就好。

## 真正麻煩的第三種：kGcCauseForNativeAlloc

前面把大頭都搬去 native 之後，`kGcCauseForAlloc` 跟 `kGcCauseBackground` 確實好處理多了，可是很快就會在 log 裡看到另外一個更常洗版的傢伙：`kGcCauseForNativeAlloc`。

我知道 C++ 沒有 GC(這應該算資工系常識吧)。

但 `kGcCauseForNativeAlloc` 其實是 ART 為了幫 native 搶救記憶體才觸發的 java GC，當 `NativeAllocationGcWatermark` 超標或是 native `malloc` 空間不夠時，ART 會想說「搞不好是 java heap 裡還有幾個已經沒人用、但身上綁著 native pointer 的物件還沒收掉，我先幫你 GC 一次看看能不能清出空間」，像 `Bitmap`、`CameraMetadataNative`、TFLite buffer wrapper 全都是這種結構。

整個觸發鏈大概長這樣：

```text
JNI malloc(50MB)
  -> 系統記憶體不足
  -> ART 觸發 GC (kGcCauseForNativeAlloc)
  -> 清理 Java heap 中綁定 native pointer 的物件
  -> 透過 NativeAllocationRegistry 呼叫 Cleaner -> free native memory
  -> malloc 重試 (成功，或還是不夠就 crash)
```

上面提到的 `NativeAllocationRegistry` 是 android 提供的工具類別，拿來把 java wrapper 物件(像 Bitmap wrapper 或 TFLite wrapper)跟 native 資源(`malloc()` 出來的 pointer)綁在一起。註冊的時候會附上 java reference、native free 函式(finalizer)跟這塊 native memory 的大小，等這個 java 物件被 GC 收掉時，ART 就會透過 `Cleaner` 自動呼叫你註冊的 native free 把記憶體還回去。

概念很簡單，java 物件死了，底下的 native 記憶體就跟著解脫。

## 壓低 kGcCauseForNativeAlloc 的基本功

要讓這種 GC 少出現，其實沒啥黑魔法，全都是寫 C++ 跟 JNI 的基本功。

最重要的就是把物件跟 buffer 池化重用，別每一幀都在建新的 `Bitmap`：

```cpp
// 每幀都新建，native 壓力直接炸掉
Bitmap* newBitmap = createBitmap();

// 改用 buffer pool / image pool 重用
Bitmap* reusedBitmap = bitmapPool.acquire();
```

另外幾件事平時在 code review 的時候都會盯著看，每次 decode 完 bitmap 用完馬上 `recycle()` 再設成 `null`，尺寸也別 decode 超過螢幕解析度，`CameraMetadataNative` 這類物件用完立刻 `close()`，自己 `malloc` 出來的 native buffer 務必跟 `free()` 一一對應，別長時間捏著一大塊 native buffer 不放。

如果要讓 ART 知道底下其實吃了不少 native 記憶體，可以用 `NativeAllocationRegistry.registerNativeAllocation()` 登記，或是直接用 direct `ByteBuffer`(ART 追蹤得到它的 native heap)，還有別讓 java wrapper 活太久，不然 `Cleaner` 一直不觸發，native 空間就會卡在那邊下不來。

沒有最好的參數，只有最適合當下情境的配置。

優化就是苦工。

寫到這邊，上面的叮囑根本就像是個老鳥在跟新來的 RD 諄諄教誨，但這卻是很實際的，有關系統面的調整已經沒啥好再多談了，接下來要回到實際 app 端能做的事情，怎麼寫出好的 code，尤其是 JNI 那塊。

## 參考資料

- https://blog.csdn.net/Androiddddd/article/details/109678554
- https://juejin.cn/post/6891918738846105614
- https://github.com/Timdk857/Android-Architect-Growth-Path-1
