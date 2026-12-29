# Android 18 Time-based GC（上）：翻完 AOSP 17 r2 原始碼，把面積公式、Native 盲區跟跨 Runtime 權衡一次看透

> 原文網址：https://boochlin.com/?p=1736
> 發布日期：2026-12-21
> 文章編號：1736

![TIME OWNS THE HEAP.](../../assets/images/godfather_timebased_gc_part1_cover.webp)

> **Android 18 Time-based GC 三部曲**：上篇（原理與 AOSP 17 r2 原始碼）｜[中篇（App／JNI 遷移排雷）](https://boochlin.com/?p=1743)｜[下篇（2GB 爛裝置系統重調）](https://boochlin.com/?p=1770)

這篇是我把 Android 17／18 新上線的 time-based garbage collection triggering 從官方部落格一路翻進 AOSP `android-17.0.0_r2` 原始碼後的完整筆記。

以前寫 2GB 門禁機，我最不想碰的其實不是 JNI，是 `dalvik.vm.heap*` 那一排彼此打架的參數。現在 Google 打算在 Android 18 預設全面換掉舊制，而且不管你的 `targetSdk` 設多少都會套用（Android 17 已經當作 OEM 選配放進 ART，Pixel 實機有開，模擬器還沒開）。

整組筆記我拆成三篇：這篇專打原理、AOSP 17 `r2` 原始碼跟跨 runtime 視野，不放專案抓 bug；[中篇](https://boochlin.com/?p=1743)寫 App／JNI 遷移手冊跟舊專案體檢修法；[下篇](https://boochlin.com/?p=1770)則拿這組公式代進 2GB 門禁機重算全層參數。

![Android 17/18 Time-based GC — AOSP 17 r2 Internals](../../assets/images/timebased_gc_part1_aosp17r2_diagram.webp)

## 舊制七顆旋鈕的真實算式，跟兩個補不起來的盲點

以前那套叫 utilization-based GC triggering，ART 要猜啥時候收垃圾，得同時看七個參數：`heapsize`、`heapgrowthlimit`、`heapstartsize`、`heaptargetutilization`、`heapminfree`、`heapmaxfree` 跟 `foreground-heap-growth-multiplier`。

我自己每次打開 `device.mk` 看到這一排都覺得蠻頭痛。

每次 GC 完，ART 都在跑這段算式決定下次門檻：

```text
delta = bytes_allocated * (1.0 / heaptargetutilization - 1.0)
delta = clamp(delta, heapminfree, heapmaxfree)
if (foreground) delta = delta * (1 + foreground-heap-growth-multiplier)
target_footprint = min(bytes_allocated + delta, growth_limit)
```

這裡面藏了幾個很反直覺的坑。

大家常以為 `foreground-heap-growth-multiplier` 設成 `2` 是乘兩倍，其實它是乘 `1 + 2 = 3` 倍。所以 `heapmaxfree` 設 `32m` 的時候，前景實際放行的不可達物件上限跑到 `96 MB`；原本寫 `0.5` 的 `heaptargetutilization` 在 `live = 32 MB` 時使用率掉到 **`25%`**，就算 `live = 41 MB` 也才接近 `30%`。

不過別忘了一個例外。

翻 `runtime.cc` 的 `is_low_memory_mode_` 會看到：有開 `ro.config.low_ram=true` 而且沒顯式覆寫倍率的話，ART 會自己把前景倍數壓回 `1.0f`，不會幫你乘三倍。

而且在 2GB 跟 6GB 預設值（`heapminfree` 分別是 `512 KB` 與 `8 MB`）底下，`heaptargetutilization` 實際管得到的 `live heap` 區間大約只佔 `heapgrowthlimit` 範圍的 10%（2GB 約 11.7%、6GB 約 9.4%），剩下時間幾乎都是 `minfree` 跟 `maxfree` 在硬控場。

老實說，這組預設表也拖蠻久沒動。AOSP 主線 `frameworks/native/build/` 裡的 `phone-xhdpi-2048-dalvik-heap.mk` 是 2012 年寫的，4GB 跟 6GB 直到 2019 年才補，之後停在 6GB（8GB／12GB／16GB 只有下游 ROM 自己補）。

除了旋鈕難調，我自己在實機上最常撞到兩個先天盲點。

第一個是跨行程 ROI 完全失衡，小 live heap 但狂配物件的行程一直燒 cpu 卻只省一點點空間，大 live heap 但慢配置的行程反而長期抱著一大塊垃圾不收；第二個是閒置 app 只要停在 `target_footprint` 下方一點點，沒有新配置就永遠不會收垃圾（早期一堆人只好偷塞 `System.gc()` 硬叫醒它，說真的這種做法反而拖垮效能）。

## 翻進 AOSP 17 r2 原始碼：面積公式、排程跟版本邊界

所以 Google 把策略換成 time-based triggering，核心目標就一條等式：讓 GC 吃掉單顆 cpu 時間的比例，等於不可達物件佔整機記憶體的比例。

```text
cpu_cost_of_gc / time_since_gc = bytes_allocated_since_gc / total_device_memory
```

換個畫面看比較直觀。把兩次 GC 之間新增的不可達記憶體畫成曲線，只要面積撞到固定門檻就開收：

```text
threshold = 0.5 * cpu_cost_of_gc * total_device_memory
```

拿官方那組數字驗算一下就懂：一次 GC 吃 `200 ms` cpu、每 `30` 秒跑一次，約佔單顆 cpu 的 `0.67%`；一台 `8 GiB` 裝置 live heap `100 MiB`、max heap `160 MiB`，那 `60 MiB` 死物件佔整機 `0.73%`。

`0.67%` 略小於 `0.73%`。

新制就會把回收往前拉，平衡在大約 `0.7%` cpu 跟 `0.7%` 記憶體。

我自己翻完 `android-17.0.0_r2` 的 `runtime/gc/time_based_gc_trigger.cc` 跟 `heap.cc`，有五個官方沒寫死、但實戰超容易誤判的細節。

第一個是**三角跟矩形要分開算**。

如果 app 以固定速率 `R` 持續配置，面積是三角形 `0.5 * R * t^2`，解出來 `Δt = √(cpu_cost * M / R)`、`ΔB = √(cpu_cost * M * R)`；但如果是短爆發配完 `B` 大小就停手待機，面積改按矩形 `B * t_idle` 平推，沒有那個 `0.5` 係數，純待機等待秒數是 `t_idle = threshold / B`（如果爆發期本身拉很長，分子還得先扣掉爆發階段預先累積的面積）。

第二個是**總記憶體分母怎麼抓**。

`TimeBasedGcTrigger::GetTotalMemoryKb()` 透過 `sysconf(_SC_PHYS_PAGES)` 搭 `_SC_PAGESIZE` 取得總實體記憶體頁數（等價 `sysinfo`／`MemTotal`），只扣除開機 Bootloader／Modem 等靜態保留區，不管執行期被 ION／DMA-BUF 鎖死的頁面。

在 `time_based_gc_triggering_via_integral` 路徑下，門檻係數寫成 `total_memory_kb / (2.0 * memory_gc_cost_factor)`。我翻 `AndroidRuntime.cpp` 還順便看到 `dalvik.vm.heap-memory-gc-cost-factor` 這顆 `double` 內部屬性（範圍 `0.1`～`100.0`，預設 `1.0`），我在下篇就是靠它對沖 2GB 門禁機的 DMA 分母失真。

第三個是 **`cpu_cost_of_gc` 到底量哪一條執行緒**。

`heap.cc` 呼叫 `GetThreadCpuTimeNs()`，底層走 `clock_gettime(CLOCK_THREAD_CPUTIME_ID)`，量的是單一 GC 執行緒的 cpu 時間，物理上恆小於等於 wall-clock。現代 CC 跟 CMC 回收器也已經不用舊式 `Heap thread pool`（AOSP 17 `r2` 的 `runtime.cc` 連建池呼叫都拿掉了），背景回收主體就靠 `HeapTaskDaemon`（`nice +4`），併發協助都落在 mutator 執行緒上。

第四個是**純時間排程跟 17 r2 的冷啟動過渡**。

為了讓停擺的 app 也能準時回收，ART 在 `HeapTaskDaemon` 裡掛了 `threshold check task`（Perfetto 開 `dalvik` tag 看得到）。怕每次配置都搶鎖重排計時器，它會故意把檢查點排早一點，醒來發現沒啥新配置再往後推。

這設計我覺得很聰明。

要注意一個版本細節。官方寫 Android 18 目標不再需要冷啟動 `heapstartsize` 特例，不過截至 `android-17.0.0_r2`，process fork 後在首次 GC 完成前仍會先跑 `ReduceTargetFootprintTask` 退回 `heapstartsize`，收完第一輪才正式切換進 time-based；而撞上 `heapgrowthlimit` 前也已有 `ProactiveGcRequested` 跟 `concurrent_start_bytes_` 試圖提早拉併發 GC。

第五個是 **`Runtime.totalMemory()` 跟 `dumpsys meminfo` 語意反轉**。

新制把 `ideal_footprint` 設在 `growth_limit`，所以 `totalMemory()`（對應 `Dalvik Heap Size`）改成回報 `growth_limit`，`freeMemory()`（`Heap Free`）變成 `growth_limit - allocated`，官方還明講未來更新可能再改。我之後只會拿兩者差值或 `Heap Alloc` 看已配置量，絕不再拿它們預測下次 GC。

## 分代吞吐量選型跟 Native 雙進度盲區

ART 會看條件挑 Young GC 或 Full GC，新制的選法我自己蠻喜歡的：Full GC 跑完第一次預設走 Young；之後就比誰的預期吞吐量 `bytes_reclaimed / time_taken` 比較高。

如果這段期間新配置夠多、Young 算下來比 Full 划算，ART 甚至會故意等過 Full 門檻也要選 Young，直到 Young 壓不住 heap 成長才退回 Full。

比較關鍵的改動在 Native 這一側。

舊制只要因為 native allocation 叫起回收，幾乎一律跑昂貴的 Full GC；新制把 managed 跟 native 拆成兩條時間積分進度（`time_based_gc_threshold_progress_` 跟 `time_based_gc_threshold_native_progress_`），套用同一套算式之後，`kGcCauseForNativeAlloc` 終於能挑 throughput 更高的 **Young GC** 了。

至於 native 位元組總量怎麼來，ART 加總了兩個來源：由 `mallinfo().uordblks`（目前 in-use 總量）算出 `malloc`/`new` 淨增量，加上 `native_bytes_registered_` 顯式註冊的位元組（像 `NativeAllocationRegistry.createMalloced` 走 `mallinfo`，不會重複算進註冊量）。

但這裡躺著一個很大的盲區。

**只有當 ART 明確收到 native allocation 通知時，才會把兩條進度加起來檢查。**

純靠時間經過、平常配置一般 Java 物件，或是 C++ 層繞過 `malloc` 走 `mmap`／ION 卻沒註冊的緩衝區，完全不會算進 native 條件裡。

講白了，閒置待機的那塊 native buffer，永遠不會靠時間自己被掃掉。

## 把鏡頭拉遠：四家 Runtime 怎麼解同一道題

這個思路其實借自 Marisa Kirisame 等人在 OOPSLA 2022 提的 MemBalancer（平方根規則不用跨行程通訊就能把 ram 從大胖子挪給快配置行程）。

我把其他三家放進同一張表對比，就更容易看懂 Android 的取捨邊界：

| Runtime / 方案 | 核心平衡機制 | 優點 | 先天盲區 / 代價 |
| --- | --- | --- | --- |
| **Android ART 17/18** | 固定 `MemTotal` 平方根＋時間衰減 | 免調 4 顆旋鈕、待機自動縮容 | 不知執行期 ION/DMA 佔用；劇烈相位切換會滯後 |
| **OpenJDK AHS** | 容器 cgroup 剩餘空間回饋調整 | 動態閃避 off-heap 與 sidecar | 依賴容器遙測，調校複雜度高 |
| **Go `GOMEMLIMIT`** | 全 runtime 軟上限＋GC Pacer | 優先保活、防容器 OOM | 軟牆壓太緊容易掉進 thrashing（死亡螺旋） |
| **V8 `MemoryReducer` / Oilpan** | 閒置壓縮＋統一 C++/JS 追蹤 | 根治外部記憶體漏報 | Android JNI 第三方 C++ lib 不可能併進 ART |

我覺得蠻有趣的是，同在 Google，後端 JVM 團隊推動 OpenJDK AHS 堅持走即時容器感知回饋，Android 端 ART 卻挑了開迴路固定 `MemTotal`；而 V8 試完外部手動申報後索性把 DOM 併進 Oilpan 統一追蹤，Android 面對一堆閉源 OpenCV／相機／AI SDK 根本做不到這步。

所以回到我自己寫 app 跟調系統，剩下的事其實很單純。

把生命週期跟配置率拿回自己手上。

至於怎麼改真實專案裡的 `finalize()` 跟 `184.6 MiB/s` 配置炸彈，接著看[中篇](https://boochlin.com/?p=1743)；2GB 工控板怎麼防分母失真，就在[下篇](https://boochlin.com/?p=1770)（下篇直接代入這台機器的實測數字，不重推這篇的公式）。

> **Android 18 Time-based GC 三部曲**：上篇（原理與 AOSP 17 r2 原始碼）｜[中篇（App／JNI 遷移排雷）](https://boochlin.com/?p=1743)｜[下篇（2GB 爛裝置系統重調）](https://boochlin.com/?p=1770)

## 參考資料

- [How it works: time-based garbage collection triggering (Android Developers Blog)](https://developer.android.com/blog/posts/time-based-garbage-collection-triggering)
- [Optimal Heap Limits for Reducing Browser Memory Use (MemBalancer, OOPSLA 2022)](https://arxiv.org/abs/2204.10455)
- [A Guide to the Go Garbage Collector (GOGC & GOMEMLIMIT)](https://go.dev/doc/gc-guide)
- [V8 Blog: Idle-Time Garbage-Collection Scheduling](https://v8.dev/blog/free-garbage-collection)
- [V8 Blog: High-performance garbage collection for C++ (Oilpan)](https://v8.dev/blog/high-performance-cpp-gc)
- [OpenJDK JEP 546: Adaptive Heap Sizing for ZGC](https://openjdk.org/jeps/546)
- [OpenJDK G1 Automatic Heap Sizing (JDK-8359211)](https://bugs.openjdk.org/browse/JDK-8359211)
- [Android 18 Time-based GC（中）：App 與 JNI 遷移排雷手冊，從 Compose 隱形配置到 2GB 門禁機 184 MiB/s 體檢](https://boochlin.com/?p=1743)
- [Android 爛裝置想跑人臉辨識 番外二 – Time-based GC 廢掉四顆舊參數之後，2GB 門禁機要怎麼重調才更耐操](https://boochlin.com/?p=1770)
