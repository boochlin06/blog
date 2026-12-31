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

## 互動模擬實驗室：自己拉滑桿看波形跟 PSI

公式用看的容易飄掉，我乾脆把算式做進下面。

直接拉 RAM、DMA 保留區跟配置速率 R，就能同時看舊制跟新制的鋸齒波、CPU%，還有 Memory PSI 什麼時候衝過 LMKD 門檻。

<!-- booch-gc-sim:start -->
<div class="booch-gc-sim" data-booch-gc-sim="1">
<style>
.booch-gc-sim {
  --gc-bg: #141817;
  --gc-card: #191E1C;
  --gc-card-2: #101413;
  --gc-fg: #E7EAE5;
  --gc-muted: #969E98;
  --gc-border: rgba(231, 234, 229, 0.16);
  --gc-primary: #D6856A;
  --gc-primary-fg: #141817;
  --gc-code-fg: #E5C8B8;
  --gc-link: #D6856A;
  --gc-c1: #D6856A;
  --gc-c2: #8FB395;
  --gc-c3: #EAB308;
  --gc-c4: #60A5FA;
  --gc-c5: #C084FC;
  --gc-success: #8FB395;
  --gc-warning: #F59E0B;
  --gc-error: #F87171;
  container-type: inline-size;
  container-name: gc-sim;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  margin: 1.25rem 0;
  padding: 1rem;
  border-radius: 14px;
  border: 1px solid var(--gc-border);
  background: var(--gc-bg);
  color: var(--gc-fg);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", "PingFang TC", sans-serif;
  font-size: 14px;
  line-height: 1.5;
  overflow-x: hidden;
}
.booch-gc-sim *, .booch-gc-sim *::before, .booch-gc-sim *::after {
  box-sizing: border-box;
}
@media (prefers-color-scheme: light) {
  body:not(.booch-preview-b):not(.booch-preview-c) .booch-gc-sim:not([data-gc-theme]) {
    --gc-bg: #fafaf9;
    --gc-card: #ffffff;
    --gc-card-2: #f6f2ec;
    --gc-fg: #1c1917;
    --gc-muted: #57534e;
    --gc-border: #e7e5e4;
    --gc-primary: #b45309;
    --gc-primary-fg: #ffffff;
    --gc-code-fg: #92400e;
    --gc-link: #b45309;
    --gc-c1: #b45309;
    --gc-c2: #047857;
    --gc-c3: #d97706;
    --gc-c4: #2563eb;
    --gc-c5: #7c3aed;
    --gc-success: #15803d;
    --gc-warning: #b45309;
    --gc-error: #dc2626;
  }
}
.booch-gc-sim[data-gc-theme="dark"] {
  --gc-bg: #141817;
  --gc-card: #191E1C;
  --gc-card-2: #101413;
  --gc-fg: #E7EAE5;
  --gc-muted: #969E98;
  --gc-border: rgba(231, 234, 229, 0.16);
  --gc-primary: #D6856A;
  --gc-primary-fg: #141817;
  --gc-code-fg: #E5C8B8;
  --gc-link: #D6856A;
  --gc-c1: #D6856A;
  --gc-c2: #8FB395;
  --gc-c3: #EAB308;
  --gc-c4: #60A5FA;
  --gc-c5: #C084FC;
  --gc-success: #8FB395;
  --gc-warning: #F59E0B;
  --gc-error: #F87171;
}
.booch-gc-sim[data-gc-theme="light"] {
  --gc-bg: #fafaf9;
  --gc-card: #ffffff;
  --gc-card-2: #f6f2ec;
  --gc-fg: #1c1917;
  --gc-muted: #57534e;
  --gc-border: #e7e5e4;
  --gc-primary: #b45309;
  --gc-primary-fg: #ffffff;
  --gc-code-fg: #92400e;
  --gc-link: #b45309;
  --gc-c1: #b45309;
  --gc-c2: #047857;
  --gc-c3: #d97706;
  --gc-c4: #2563eb;
  --gc-c5: #7c3aed;
  --gc-success: #15803d;
  --gc-warning: #b45309;
  --gc-error: #dc2626;
}
html.booch-b-root .booch-gc-sim,
body.booch-preview-b .booch-gc-sim {
  --gc-bg: #141817;
  --gc-card: #191E1C;
  --gc-card-2: #101413;
  --gc-fg: #E7EAE5;
  --gc-muted: #969E98;
  --gc-border: rgba(231, 234, 229, 0.16);
  --gc-primary: #D6856A;
  --gc-primary-fg: #141817;
  --gc-code-fg: #E5C8B8;
  --gc-link: #D6856A;
  --gc-c1: #D6856A;
  --gc-c2: #8FB395;
  --gc-c3: #EAB308;
  --gc-c4: #60A5FA;
  --gc-c5: #C084FC;
  --gc-success: #8FB395;
  --gc-warning: #F59E0B;
  --gc-error: #F87171;
}
html.booch-c-root .booch-gc-sim,
body.booch-preview-c .booch-gc-sim {
  --gc-bg: #fafaf9;
  --gc-card: #ffffff;
  --gc-card-2: #f6f2ec;
  --gc-fg: #1c1917;
  --gc-muted: #57534e;
  --gc-border: #e7e5e4;
  --gc-primary: #b45309;
  --gc-primary-fg: #ffffff;
  --gc-code-fg: #92400e;
  --gc-link: #b45309;
  --gc-c1: #b45309;
  --gc-c2: #047857;
  --gc-c3: #d97706;
  --gc-c4: #2563eb;
  --gc-c5: #7c3aed;
  --gc-success: #15803d;
  --gc-warning: #b45309;
  --gc-error: #dc2626;
}
.booch-gc-sim .gc-stack { display: flex; flex-direction: column; gap: 1rem; min-width: 0; }
.booch-gc-sim .gc-stack-sm { display: flex; flex-direction: column; gap: 0.65rem; min-width: 0; }
.booch-gc-sim .gc-header {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding-bottom: 0.85rem;
  border-bottom: 1px solid var(--gc-border);
}
@container gc-sim (min-width: 680px) {
  .booch-gc-sim .gc-header {
    flex-direction: row;
    align-items: flex-end;
    justify-content: space-between;
  }
}
.booch-gc-sim .gc-eyebrow {
  margin: 0 0 0.2rem;
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--gc-muted);
}
.booch-gc-sim .gc-title {
  margin: 0;
  font-size: 1.18rem;
  font-weight: 700;
  line-height: 1.3;
  color: var(--gc-fg);
}
.booch-gc-sim .gc-subtitle {
  margin: 0.25rem 0 0;
  font-size: 12.5px;
  color: var(--gc-muted);
  line-height: 1.55;
}
.booch-gc-sim .gc-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  flex-shrink: 0;
}
.booch-gc-sim .gc-ext-link {
  display: inline-flex;
  align-items: center;
  padding: 0.28rem 0.6rem;
  border-radius: 6px;
  border: 1px solid var(--gc-border);
  background: var(--gc-card);
  color: var(--gc-link);
  font-size: 12px;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
}
.booch-gc-sim .gc-ext-link:hover {
  border-color: var(--gc-primary);
  text-decoration: underline;
}
.booch-gc-sim code.gc-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.88em;
  padding: 0.1rem 0.35rem;
  border-radius: 4px;
  background: var(--gc-card-2);
  border: 1px solid var(--gc-border);
  color: var(--gc-code-fg);
}
.booch-gc-sim .gc-tablist {
  display: flex;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  white-space: nowrap;
  scrollbar-width: thin;
  border-bottom: 1px solid var(--gc-border);
  gap: 0.15rem;
}
.booch-gc-sim .gc-tab {
  position: relative;
  flex: none;
  padding: 0.65rem 0.9rem;
  font-size: 13px;
  font-weight: 600;
  color: var(--gc-muted);
  background: transparent;
  border: 0;
  cursor: pointer;
  transition: color 0.15s ease;
  font-family: inherit;
}
.booch-gc-sim .gc-tab:hover { color: var(--gc-fg); }
.booch-gc-sim .gc-tab[aria-selected="true"] { color: var(--gc-primary); }
.booch-gc-sim .gc-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  inset: auto 0 0;
  border-bottom: 3px solid var(--gc-primary);
}
.booch-gc-sim .gc-tab:focus-visible,
.booch-gc-sim .gc-preset-btn:focus-visible,
.booch-gc-sim .gc-action-btn:focus-visible,
.booch-gc-sim .gc-core-btn:focus-visible {
  outline: 2px solid var(--gc-primary);
  outline-offset: 2px;
}
.booch-gc-sim .gc-panel { padding-top: 0.9rem; min-width: 0; }
.booch-gc-sim .gc-panel[hidden] { display: none; }
.booch-gc-sim .gc-presets {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
}
.booch-gc-sim .gc-presets-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--gc-muted);
  margin-right: 0.15rem;
}
.booch-gc-sim .gc-preset-btn,
.booch-gc-sim .gc-action-btn,
.booch-gc-sim .gc-core-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  padding: 0.42rem 0.72rem;
  border-radius: 7px;
  border: 1px solid var(--gc-border);
  background: var(--gc-card);
  color: var(--gc-fg);
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
  line-height: 1.35;
}
.booch-gc-sim .gc-preset-btn:hover,
.booch-gc-sim .gc-action-btn:hover,
.booch-gc-sim .gc-core-btn:hover {
  border-color: var(--gc-primary);
}
.booch-gc-sim .gc-preset-btn[data-active="true"],
.booch-gc-sim .gc-core-btn[data-active="true"] {
  border-color: var(--gc-primary);
  background: color-mix(in srgb, var(--gc-primary) 15%, var(--gc-card));
  color: var(--gc-fg);
  font-weight: 600;
}
.booch-gc-sim .gc-btn-primary {
  background: var(--gc-primary);
  color: var(--gc-primary-fg);
  border-color: var(--gc-primary);
  font-weight: 600;
}
.booch-gc-sim .gc-btn-danger {
  border-color: var(--gc-error);
  color: var(--gc-error);
}
.booch-gc-sim .gc-grid-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
  align-items: start;
}
.booch-gc-sim .gc-grid-2 {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.85rem;
}
.booch-gc-sim .gc-grid-3 {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.75rem;
}
.booch-gc-sim .gc-kpi-strip {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.65rem;
}
@container gc-sim (min-width: 560px) {
  .booch-gc-sim .gc-grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .booch-gc-sim .gc-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container gc-sim (min-width: 680px) {
  .booch-gc-sim .gc-grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@container gc-sim (min-width: 860px) {
  .booch-gc-sim .gc-grid-main { grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); }
  .booch-gc-sim .gc-kpi-strip { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
.booch-gc-sim .gc-card {
  background: var(--gc-card);
  border: 1px solid var(--gc-border);
  border-radius: 12px;
  padding: 0.9rem;
  min-width: 0;
}
.booch-gc-sim .gc-card-sub {
  background: var(--gc-card-2);
  border: 1px solid var(--gc-border);
  border-radius: 9px;
  padding: 0.72rem;
  min-width: 0;
}
.booch-gc-sim .gc-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.45rem;
  padding-bottom: 0.55rem;
  border-bottom: 1px solid var(--gc-border);
  margin-bottom: 0.65rem;
}
.booch-gc-sim .gc-heading-2 {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--gc-fg);
}
.booch-gc-sim .gc-heading-3 {
  margin: 0;
  font-size: 0.8rem;
  font-weight: 700;
  letter-spacing: 0.03em;
}
.booch-gc-sim .gc-badge {
  display: inline-flex;
  align-items: center;
  font-size: 11.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  padding: 0.18rem 0.5rem;
  border-radius: 6px;
  border: 1px solid var(--gc-border);
  background: var(--gc-card-2);
  color: var(--gc-fg);
  white-space: nowrap;
}
.booch-gc-sim .gc-fieldset {
  border: 0;
  margin: 0;
  padding: 0;
}
.booch-gc-sim .gc-legend {
  font-size: 12px;
  font-weight: 600;
  color: var(--gc-muted);
  margin-bottom: 0.35rem;
}
.booch-gc-sim .gc-row-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 0.55rem 0.95rem;
  align-items: center;
}
.booch-gc-sim .gc-check-label {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 12px;
  cursor: pointer;
  color: var(--gc-fg);
}
.booch-gc-sim .gc-slider-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.5rem;
  font-size: 12px;
}
.booch-gc-sim .gc-slider-label { color: var(--gc-muted); }
.booch-gc-sim .gc-slider-val {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--gc-fg);
  white-space: nowrap;
}
.booch-gc-sim input[type="range"].gc-slider {
  --slider-track-size: 0.42rem;
  --slider-thumb-size: 1.15rem;
  --slider-track-radius: 999px;
  --slider-thumb-radius: 50%;
  --slider-track-color: var(--gc-border);
  --slider-fill-color: var(--gc-primary);
  --slider-thumb-color: var(--gc-primary);
  --attr-min: 0;
  --attr-max: 100;
  --control-value: 50;
  --slider-progress: calc((var(--control-value) - var(--attr-min)) / (var(--attr-max) - var(--attr-min)) * 100%);
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 2.2rem;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}
.booch-gc-sim input[type="range"].gc-slider::-webkit-slider-runnable-track {
  height: var(--slider-track-size);
  border: 0;
  border-radius: var(--slider-track-radius);
  background: linear-gradient(to right, var(--slider-fill-color) var(--slider-progress), var(--slider-track-color) var(--slider-progress));
}
.booch-gc-sim input[type="range"].gc-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: var(--slider-thumb-size);
  height: var(--slider-thumb-size);
  margin-top: calc((var(--slider-track-size) - var(--slider-thumb-size)) / 2);
  border: 0;
  border-radius: var(--slider-thumb-radius);
  background: var(--slider-thumb-color);
}
.booch-gc-sim input[type="range"].gc-slider::-moz-range-track {
  height: var(--slider-track-size);
  border: 0;
  border-radius: var(--slider-track-radius);
  background: var(--slider-track-color);
}
.booch-gc-sim input[type="range"].gc-slider::-moz-range-progress {
  height: var(--slider-track-size);
  border-radius: var(--slider-track-radius);
  background: var(--slider-fill-color);
}
.booch-gc-sim input[type="range"].gc-slider::-moz-range-thumb {
  width: var(--slider-thumb-size);
  height: var(--slider-thumb-size);
  border: 0;
  border-radius: var(--slider-thumb-radius);
  background: var(--slider-thumb-color);
}
.booch-gc-sim input[type="range"].gc-slider:focus-visible {
  outline: 2px solid var(--gc-primary);
  outline-offset: 3px;
  border-radius: 6px;
}
.booch-gc-sim input[type="checkbox"].gc-check,
.booch-gc-sim input[type="radio"].gc-radio {
  accent-color: var(--gc-primary);
  width: 1rem;
  height: 1rem;
  margin: 0;
  cursor: pointer;
}
.booch-gc-sim .gc-canvas {
  display: block;
  width: 100%;
  max-width: 100%;
}
.booch-gc-sim .gc-legend-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem 0.9rem;
  font-size: 11.5px;
  color: var(--gc-muted);
}
.booch-gc-sim .gc-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
}
.booch-gc-sim .gc-swatch {
  display: inline-block;
  width: 14px;
  height: 3px;
  border-radius: 2px;
}
.booch-gc-sim .gc-swatch-dash {
  display: inline-block;
  width: 14px;
  height: 0;
  border-top: 2px dashed currentColor;
}
.booch-gc-sim .gc-dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.55rem 0.75rem;
  margin: 0;
  font-size: 12px;
}
.booch-gc-sim .gc-dl dt { color: var(--gc-muted); margin: 0; font-size: 11.5px; }
.booch-gc-sim .gc-dl dd {
  margin: 0.1rem 0 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  font-size: 0.95rem;
  color: var(--gc-fg);
}
.booch-gc-sim .gc-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--gc-muted);
}
.booch-gc-sim .gc-note-sep {
  border-top: 1px solid var(--gc-border);
  padding-top: 0.55rem;
  margin-top: 0.55rem;
}
.booch-gc-sim .gc-insight {
  background: var(--gc-card);
  border: 1px solid var(--gc-border);
  border-left: 3px solid var(--gc-primary);
  border-radius: 10px;
  padding: 0.72rem 0.9rem;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--gc-fg);
}
.booch-gc-sim .gc-table-wrap { overflow-x: auto; max-width: 100%; }
.booch-gc-sim .gc-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  text-align: left;
}
.booch-gc-sim .gc-table th {
  padding: 0.45rem 0.55rem;
  border-bottom: 1px solid var(--gc-border);
  color: var(--gc-muted);
  font-weight: 600;
  white-space: nowrap;
}
.booch-gc-sim .gc-table td {
  padding: 0.45rem 0.55rem;
  border-bottom: 1px solid var(--gc-border);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.booch-gc-sim .gc-table tr:last-child td { border-bottom: 0; }
.booch-gc-sim .gc-prog-track {
  height: 9px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--gc-border);
}
.booch-gc-sim .gc-prog-bar {
  height: 100%;
  width: 0%;
  transition: width 0.2s ease;
}
.booch-gc-sim .gc-log {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  font-size: 11.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: var(--gc-fg);
}
.booch-gc-sim .gc-kpi-mini {
  background: var(--gc-card);
  border: 1px solid var(--gc-border);
  border-radius: 10px;
  padding: 0.68rem 0.78rem;
  min-width: 0;
}
.booch-gc-sim .gc-kpi-mini-label {
  font-size: 11.5px;
  color: var(--gc-muted);
  margin-bottom: 0.2rem;
}
.booch-gc-sim .gc-kpi-mini-val {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 0.96rem;
  font-weight: 700;
  color: var(--gc-fg);
}
.booch-gc-sim .gc-kpi-mini-sub {
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  color: var(--gc-muted);
  margin-top: 0.15rem;
}
.booch-gc-sim .gc-footer {
  margin-top: 1rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--gc-border);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.45rem 1rem;
  font-size: 11.5px;
  color: var(--gc-muted);
}
.booch-gc-sim .gc-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
}
.booch-gc-sim .gc-causal-strip {
  display: grid;
  grid-template-columns: 1fr;
  gap: 0.55rem;
  margin-top: 0.85rem;
}
@container gc-sim (min-width: 720px) {
  .booch-gc-sim .gc-causal-strip {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
.booch-gc-sim .gc-causal-step {
  background: var(--gc-card);
  border: 1px solid var(--gc-border);
  border-radius: 10px;
  padding: 0.65rem 0.8rem;
  font-size: 12px;
  line-height: 1.5;
}
.booch-gc-sim .gc-causal-step-kicker {
  display: inline-block;
  font-size: 11px;
  font-weight: 700;
  color: var(--gc-primary);
  margin-bottom: 0.2rem;
}
.booch-gc-sim .gc-causal-step-title {
  font-weight: 700;
  color: var(--gc-fg);
  margin-bottom: 0.15rem;
}
.booch-gc-sim .gc-causal-step-desc {
  color: var(--gc-muted);
  margin: 0;
}
.booch-gc-sim .gc-glossary {
  background: var(--gc-card);
  border: 1px solid var(--gc-border);
  border-radius: 10px;
  padding: 0.55rem 0.8rem;
  margin-top: 0.6rem;
  font-size: 12px;
}
.booch-gc-sim .gc-glossary summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--gc-fg);
  list-style-position: inside;
  user-select: none;
}
.booch-gc-sim .gc-glossary summary:focus-visible {
  outline: 2px solid var(--gc-primary);
  outline-offset: 3px;
  border-radius: 4px;
}
.booch-gc-sim .gc-glossary-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 0.5rem 0.9rem;
  margin-top: 0.65rem;
  padding-top: 0.65rem;
  border-top: 1px solid var(--gc-border);
}
@container gc-sim (min-width: 680px) {
  .booch-gc-sim .gc-glossary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.booch-gc-sim .gc-glossary-item {
  line-height: 1.5;
  color: var(--gc-muted);
}
.booch-gc-sim .gc-glossary-item strong {
  color: var(--gc-fg);
}
.booch-gc-sim .gc-guide-bar {
  background: color-mix(in srgb, var(--gc-primary) 9%, var(--gc-card));
  border: 1px solid color-mix(in srgb, var(--gc-primary) 30%, var(--gc-border));
  border-radius: 10px;
  padding: 0.6rem 0.85rem;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--gc-fg);
}
.booch-gc-sim .gc-guide-bar strong {
  color: var(--gc-primary);
}
.booch-gc-sim .gc-slider-hint {
  margin: -0.15rem 0 0;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--gc-muted);
}
.booch-gc-sim .gc-causal-box {
  display: flex;
  flex-direction: column;
  gap: 0.42rem;
}
.booch-gc-sim .gc-causal-row {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  font-size: 12.5px;
  line-height: 1.55;
}
.booch-gc-sim .gc-causal-tag {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 20px;
  padding: 0 0.32rem;
  margin-top: 0.1rem;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 700;
  border: 1px solid var(--gc-border);
  background: var(--gc-card-2);
  color: var(--gc-fg);
}
.booch-gc-sim .gc-causal-tag--cause {
  border-color: color-mix(in srgb, var(--gc-c4) 55%, var(--gc-border));
  color: var(--gc-c4);
}
.booch-gc-sim .gc-causal-tag--mech {
  border-color: color-mix(in srgb, var(--gc-primary) 55%, var(--gc-border));
  color: var(--gc-primary);
}
.booch-gc-sim .gc-causal-tag--effect {
  border-color: color-mix(in srgb, var(--gc-c2) 55%, var(--gc-border));
  color: var(--gc-c2);
}
.booch-gc-sim .gc-causal-tag--warn {
  border-color: color-mix(in srgb, var(--gc-error) 60%, var(--gc-border));
  color: var(--gc-error);
}
</style>
  <header class="gc-header">
    <div style="min-width:0;flex:1 1 auto;">
      <p class="gc-eyebrow">AOSP android-17.0.0_r2 · Interactive Mental Model &amp; Telemetry Lab</p>
      <div class="gc-title" role="heading" aria-level="2">Android 18 Time-based GC 互動模擬實驗室</div>
      <p class="gc-subtitle">直接拖動 RAM、DMA 保留區、配置率 R 與 GC 耗時，同框對比舊制與新制積分（<code class="gc-code">threshold = 0.5 × cpu_cost × MemTotal / cost_factor</code>）並即時推演實際波形、CPU% 與 Linux Memory PSI。</p>
    </div>
    <div class="gc-links">
      <a href="https://boochlin.com/?p=1786" target="_blank" rel="noopener noreferrer" class="gc-ext-link">譯註 #1786</a>
      <a href="https://boochlin.com/?p=1736" target="_blank" rel="noopener noreferrer" class="gc-ext-link">上篇 #1736</a>
      <a href="https://boochlin.com/?p=1743" target="_blank" rel="noopener noreferrer" class="gc-ext-link">中篇 #1743</a>
      <a href="https://boochlin.com/?p=1770" target="_blank" rel="noopener noreferrer" class="gc-ext-link">下篇 #1770</a>
    </div>
  </header>
  <div class="gc-causal-strip" aria-label="三步看懂 GC 因果鏈">
    <div class="gc-causal-step">
      <span class="gc-causal-step-kicker">① 你動了什麼</span>
      <div class="gc-causal-step-title">硬體 RAM、DMA 與產垃圾速度 R</div>
      <p class="gc-causal-step-desc">相機吃掉多少記憶體、每秒 new 多少物件、跑在 2GB 還是 8GB 裝置，直接決定這台多快吃緊。</p>
    </div>
    <div class="gc-causal-step">
      <span class="gc-causal-step-kicker">② 垃圾車怎麼跑</span>
      <div class="gc-causal-step-title">GC 垃圾車幾秒出動一次</div>
      <p class="gc-causal-step-desc">舊制只看桶子裝幾成，新制看「垃圾量 × 擺放時間」面積。面積撞滿就掃，停手待機也會自動清。</p>
    </div>
    <div class="gc-causal-step">
      <span class="gc-causal-step-kicker">③ 手機體感</span>
      <div class="gc-causal-step-title">掉幀、耗電與被 LMKD 殺 app</div>
      <p class="gc-causal-step-desc">掃太勤吃 CPU 掉幀，拖太久撞上限被迫暫停畫面（STW），真 RAM 被擠乾就會狂壓 ZRAM 甚至被殺 app。</p>
    </div>
  </div>
  <details class="gc-glossary">
    <summary>白話名詞小抄（看不懂 live / PSI / LMKD 點這裡展開，共 8 詞）</summary>
    <div class="gc-glossary-grid">
      <div class="gc-glossary-item"><strong>存活 / 死物件（live / dead）</strong>：還留著要用的資料 vs 已經沒用、等垃圾車載走的物件。</div>
      <div class="gc-glossary-item"><strong>配置速率 R（MiB/s）</strong>：App 每秒製造多少新物件。數字越大代表產垃圾越快，最容易把 GC 逼爆。</div>
      <div class="gc-glossary-item"><strong>target footprint 門檻</strong>：整個 managed heap（存活加死物件）觸發 GC 的總水位線，不是只算垃圾；撞到這條線就必須開掃。</div>
      <div class="gc-glossary-item"><strong>ION / DMA-BUF</strong>：相機與 AI 模型直接鎖死的硬體記憶體。ART 看不到，但會把真 RAM 擠乾。</div>
      <div class="gc-glossary-item"><strong>cost_factor</strong>：AOSP 內部係數。調大（如 2.0×）等於提醒 ART「這台 RAM 很珍貴，早點收垃圾」。</div>
      <div class="gc-glossary-item"><strong>growth_limit 與 STW 撞牆</strong>：growth_limit 是單 app 的 heap 硬上限；一旦撞上又來不及背景回收，就會被迫凍結畫面等同步回收（STW），是最有感的掉幀。</div>
      <div class="gc-glossary-item"><strong>Memory PSI（some / full）</strong>：Linux 回報「有多常為了搶記憶體而卡住」。some＝至少有一個任務卡；full＝所有非 idle 任務同時停擺。</div>
      <div class="gc-glossary-item"><strong>LMKD（20% / 70%）</strong>：Android 低記憶體殺手。模擬器採常見 AOSP 預設門檻（廠商可調）：some 過 20% 開始警覺清背景，some/full 衝過 70%（模擬器雙線判定）隨時會殺前景。</div>
    </div>
  </details>
  <div class="gc-stack" style="margin-top:0.85rem;">
    <div class="gc-tablist" role="tablist" aria-label="Time-based GC 模擬分頁">
      <button type="button" role="tab" class="gc-tab" data-gc-tab="sawtooth" aria-selected="true">1. 舊制 vs 新制鋸齒波</button>
      <button type="button" role="tab" class="gc-tab" data-gc-tab="roi" aria-selected="false">2. 跨行程 ROI 搬家模擬</button>
      <button type="button" role="tab" class="gc-tab" data-gc-tab="gen-native" aria-selected="false">3. 分代交叉點＋Native 盲區</button>
      <button type="button" role="tab" class="gc-tab" data-gc-tab="telemetry" aria-selected="false">4. 實際波形＋CPU＋Memory PSI</button>
    </div>
    <!-- TAB 1 -->
    <section role="tabpanel" class="gc-panel" data-gc-panel="sawtooth" tabindex="0">
      <div class="gc-stack">
        <div class="gc-guide-bar">舊制看桶子裝幾成，新制改看垃圾量 × 時間。先點「背景爆發 2s 後純待機」，看新制怎麼在 14 秒多自己掃光，舊制停在門檻下方就完全不動。</div>
        <div class="gc-presets">
          <span class="gc-presets-label">實機預設：</span>
          <button type="button" class="gc-preset-btn" data-gc-preset="official_8g" data-active="true">官方 8GB 穩態（0.70% 平衡）</button>
          <button type="button" class="gc-preset-btn" data-gc-preset="gate_2g_raw">2GB 門禁機（未修 184.6 MiB/s）</button>
          <button type="button" class="gc-preset-btn" data-gc-preset="gate_2g_fixed">2GB 門禁機（修完＋cost_factor 2.0×）</button>
          <button type="button" class="gc-preset-btn" data-gc-preset="burst_idle">背景爆發 2s 後純待機（三角→矩形）</button>
        </div>
        <div class="gc-grid-main">
          <div class="gc-card gc-stack-sm">
            <div class="gc-card-head">
              <div class="gc-heading-2" role="heading" aria-level="3">參數控制台</div>
              <span class="gc-badge" data-gc="s1-threshold-badge" style="color:var(--gc-primary)">threshold: 819.2 MiB·s</span>
            </div>
            <fieldset class="gc-fieldset">
              <legend class="gc-legend">配置模式</legend>
              <div class="gc-row-wrap">
                <label class="gc-check-label"><input type="radio" data-gc-bind="mode" value="steady" class="gc-radio" checked /><span>穩態持續配置（三角形）</span></label>
                <label class="gc-check-label"><input type="radio" data-gc-bind="mode" value="burst_idle" class="gc-radio" /><span>爆發 2s 後純待機（梯形→矩形）</span></label>
              </div>
            </fieldset>
            <div class="gc-stack-sm">
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="s1-mem">總實體記憶體 MemTotal</label><span class="gc-slider-val" data-gc-val="mem">8192 MiB</span></div>
                <input type="range" class="gc-slider" data-gc-input="s1-mem" data-gc-bind="mem" min="1024" max="16384" step="512" value="8192" />
                <p class="gc-slider-hint">RAM 越小，新制越勤勞收垃圾（換取空間不爆）。</p>
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="s1-dma">ION / DMA-BUF 鎖死（ART 看不到）</label><span class="gc-slider-val" data-gc-val="dma">0 MiB</span></div>
                <input type="range" class="gc-slider" data-gc-input="s1-dma" data-gc-bind="dma" min="0" max="1200" step="50" value="0" />
                <p class="gc-slider-hint">拉高＝相機／AI 吃掉更多真 RAM，但 ART 不知情仍放鬆回收。</p>
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="s1-live">存活 Heap（live）</label><span class="gc-slider-val" data-gc-val="live">100 MiB</span></div>
                <input type="range" class="gc-slider" data-gc-input="s1-live" data-gc-bind="live" min="8" max="180" step="2" value="100" />
                <p class="gc-slider-hint">常駐資料量；沒撞到上限前不改變新制三角形，太高會壓縮可用緩衝空間。</p>
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="s1-rate">配置速率 R</label><span class="gc-slider-val" data-gc-val="rate">2.0 MiB/s</span></div>
                <input type="range" class="gc-slider" data-gc-input="s1-rate" data-gc-bind="rate" min="0.5" max="200" step="0.5" value="2.0" />
                <p class="gc-slider-hint">最關鍵的因！R 變 4 倍 → 新制次數跟峰值各 2 倍；舊制 CPU 飆 4 倍。</p>
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="s1-gccpu">單次 GC CPU 耗時</label><span class="gc-slider-val" data-gc-val="gccpuMs">200 ms</span></div>
                <input type="range" class="gc-slider" data-gc-input="s1-gccpu" data-gc-bind="gccpuMs" min="10" max="400" step="5" value="200" />
                <p class="gc-slider-hint">清一次越久，新制就越不敢頻繁開掃（會拉高單次容忍垃圾）。</p>
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="s1-cf">cost_factor（AOSP 內部屬性）</label><span class="gc-slider-val" data-gc-val="cf">1.0×</span></div>
                <input type="range" class="gc-slider" data-gc-input="s1-cf" data-gc-bind="cf" min="0.5" max="4.0" step="0.1" value="1.0" />
                <p class="gc-slider-hint">調大＝幫 ART 修正「真 RAM 其實沒那麼多」，提前出動壓低峰值。</p>
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="s1-gl">growth_limit（上限）</label><span class="gc-slider-val" data-gc-val="gl">256 MiB</span></div>
                <input type="range" class="gc-slider" data-gc-input="s1-gl" data-gc-bind="gl" min="64" max="512" step="16" value="256" />
                <p class="gc-slider-hint">單 App 硬上限；撞上去會直接觸發卡畫面的 STW 回收。</p>
              </div>
            </div>
            <div class="gc-row-wrap gc-note-sep">
              <label class="gc-check-label"><input type="checkbox" class="gc-check" data-gc-bind="fg" checked /><span>前景 App（foreground）</span></label>
              <label class="gc-check-label"><input type="checkbox" class="gc-check" data-gc-bind="lowram" /><span>ro.config.low_ram=true</span></label>
            </div>
            <p class="gc-note" data-gc="s1-legacy-note"></p>
          </div>
          <div class="gc-stack">
            <div class="gc-card gc-stack-sm">
              <div class="gc-card-head" style="margin-bottom:0.2rem;">
                <div>
                  <div class="gc-heading-2" role="heading" aria-level="3">60 秒 Heap 鋸齒波形：新制 Time-based vs 舊制 Utilization</div>
                  <p class="gc-note">藍/橘區為首週期積分面積（撞滿門檻即開收）；虛線為隨時間衰減的 target footprint；菱形點為純待機 <code class="gc-code">TimebasedGcThresholdCheck</code> 漸進喚醒。</p>
                </div>
              </div>
              <div class="gc-legend-row">
                <span class="gc-legend-item"><span class="gc-swatch" style="background:var(--gc-c1)"></span>Time-based 實測</span>
                <span class="gc-legend-item"><span class="gc-swatch-dash" style="color:var(--gc-c2)"></span>衰減門檻</span>
                <span class="gc-legend-item"><span class="gc-swatch" style="background:var(--gc-c4)"></span>Utilization 舊制</span>
              </div>
              <canvas class="gc-canvas" data-gc="canvas-sawtooth" style="height:290px;" aria-label="60 秒新舊制 GC 鋸齒波對比圖"></canvas>
            </div>
            <div class="gc-grid-2">
              <div class="gc-card">
                <div class="gc-card-head">
                  <div class="gc-heading-3" role="heading" aria-level="4" style="color:var(--gc-c1)">新制 Time-based（Android 18 預設）</div>
                  <span class="gc-badge" data-gc="kpi-tb-badge"></span>
                </div>
                <dl class="gc-dl">
                  <div><dt>60s GC 次數</dt><dd data-gc="kpi-tb-count">-</dd></div>
                  <div><dt>理論間隔 Δt</dt><dd data-gc="kpi-tb-interval">-</dd></div>
                  <div><dt>死物件峰值 ΔB</dt><dd data-gc="kpi-tb-peak">-</dd></div>
                  <div><dt>CPU% / ART 視角 RAM%</dt><dd data-gc="kpi-tb-ratio" style="font-size:0.84rem;">-</dd></div>
                </dl>
                <p class="gc-note gc-note-sep" data-gc="kpi-tb-dma"></p>
              </div>
              <div class="gc-card">
                <div class="gc-card-head">
                  <div class="gc-heading-3" role="heading" aria-level="4" style="color:var(--gc-c4)">舊制 Utilization-based</div>
                  <span class="gc-badge" data-gc="kpi-ut-regime"></span>
                </div>
                <dl class="gc-dl">
                  <div><dt>60s GC 次數</dt><dd data-gc="kpi-ut-count">-</dd></div>
                  <div><dt>平均間隔 Δt</dt><dd data-gc="kpi-ut-interval">-</dd></div>
                  <div><dt>固定 delta / 門檻</dt><dd data-gc="kpi-ut-peak">-</dd></div>
                  <div><dt>CPU% / 60s 末殘留垃圾</dt><dd data-gc="kpi-ut-ratio" style="font-size:0.84rem;">-</dd></div>
                </dl>
                <p class="gc-note gc-note-sep" data-gc="kpi-ut-note"></p>
              </div>
            </div>
            <div class="gc-insight" data-gc="s1-insight"></div>
          </div>
        </div>
      </div>
    </section>
    <!-- TAB 2 -->
    <section role="tabpanel" class="gc-panel" data-gc-panel="roi" hidden>
      <div class="gc-stack">
        <div class="gc-guide-bar">4 個 app 共搶同一顆 CPU 跟 RAM。把 App A 配置率往右拉，對照舊制狂掃產垃圾快的小 app、新制改照平方根法則重分回收次數。</div>
        <div class="gc-card gc-stack-sm">
          <div class="gc-card-head">
            <div>
              <div class="gc-heading-2" role="heading" aria-level="3">4 個 App 同跑 60 秒：把 GC 預算從低 ROI 行程搬到高 ROI 行程</div>
              <p class="gc-note">對照 #1786 圖 3 與圖 4：舊制只看 live heap，會狂掃「小 heap 快配置」卻放著「大 heap 慢配置」堆垃圾；新制依平方根法則自動重平衡。</p>
            </div>
            <button type="button" class="gc-action-btn" data-gc="btn-roi-reset">還原論文情境</button>
          </div>
          <div class="gc-grid-3">
            <div>
              <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="r-mem">裝置總記憶體 MemTotal</label><span class="gc-slider-val" data-gc="rv-mem">6144 MiB</span></div>
              <input type="range" class="gc-slider" data-gc-input="r-mem" data-gc="r-mem" min="2048" max="12288" step="1024" value="6144" />
            </div>
            <div>
              <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="r-a-rate">App A（小 16MiB）配置率</label><span class="gc-slider-val" data-gc="rv-a-rate">28 MiB/s</span></div>
              <input type="range" class="gc-slider" data-gc-input="r-a-rate" data-gc="r-a-rate" min="4" max="60" step="2" value="28" />
            </div>
            <div>
              <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="r-d-rate">App D（大 96MiB）配置率</label><span class="gc-slider-val" data-gc="rv-d-rate">1.5 MiB/s</span></div>
              <input type="range" class="gc-slider" data-gc-input="r-d-rate" data-gc="r-d-rate" min="0.5" max="10" step="0.5" value="1.5" />
            </div>
          </div>
        </div>
        <div class="gc-grid-2">
          <div class="gc-card gc-stack-sm">
            <div class="gc-card-head">
              <div class="gc-heading-2" role="heading" aria-level="3">舊制：Utilization-based</div>
              <div class="gc-mono" style="font-size:11.5px;color:var(--gc-muted);">
                <span data-gc="roi-ut-mem">平均死物件 - MiB</span> | <span data-gc="roi-ut-cpu">CPU - cores</span>
              </div>
            </div>
            <canvas class="gc-canvas" data-gc="canvas-roi-ut" style="height:245px;" aria-label="舊制四行程未回收記憶體曲線"></canvas>
          </div>
          <div class="gc-card gc-stack-sm">
            <div class="gc-card-head">
              <div class="gc-heading-2" role="heading" aria-level="3">新制：Time-based 自動重平衡</div>
              <div class="gc-mono" style="font-size:11.5px;color:var(--gc-muted);">
                <span data-gc="roi-tb-mem">平均死物件 - MiB</span> | <span data-gc="roi-tb-cpu">CPU - cores</span>
              </div>
            </div>
            <canvas class="gc-canvas" data-gc="canvas-roi-tb" style="height:245px;" aria-label="新制四行程未回收記憶體曲線"></canvas>
          </div>
        </div>
        <div class="gc-card gc-stack-sm">
          <div style="font-size:13px;font-weight:600;" data-gc="roi-summary"></div>
          <div class="gc-legend-row">
            <span class="gc-legend-item"><span class="gc-swatch" style="background:var(--gc-c1)"></span>App A：小 live 16 MiB / 高配置率</span>
            <span class="gc-legend-item"><span class="gc-swatch" style="background:var(--gc-c3)"></span>App B：小 live 16 MiB / 低配置率 2 MiB/s</span>
            <span class="gc-legend-item"><span class="gc-swatch" style="background:var(--gc-c5)"></span>App C：大 live 96 MiB / 高配置率 24 MiB/s</span>
            <span class="gc-legend-item"><span class="gc-swatch" style="background:var(--gc-c4)"></span>App D：大 live 96 MiB / 低配置率</span>
          </div>
          <div class="gc-table-wrap">
            <table class="gc-table">
              <thead><tr><th>行程</th><th>live / R</th><th>舊制 60s GC 次數</th><th>新制 60s GC 次數</th><th>舊制平均死物件</th><th>新制平均死物件</th></tr></thead>
              <tbody data-gc="roi-table-body"></tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
    <!-- TAB 3 -->
    <section role="tabpanel" class="gc-panel" data-gc-panel="gen-native" hidden>
      <div class="gc-stack">
        <div class="gc-guide-bar">上方比較小掃（Young）跟大掃（Full）誰每毫秒清得更多；下方連點「+64 MiB 未註冊」再推進時間，看 ART 進度條不動，吃到模擬機 512 MiB 上限直接被 LMKD 殺掉。</div>
        <div class="gc-card gc-stack-sm">
          <div class="gc-card-head">
            <div>
              <div class="gc-heading-2" role="heading" aria-level="3">分代回收選型：為什麼 Full 面積超標了，ART 還可能硬拖著等 Young？</div>
              <p class="gc-note">對照 #1786 圖 10：誰的預期吞吐量 <code class="gc-code">bytes_reclaimed / time</code> 高，ART 就選誰。交叉點右側即使 Full 進度爆表，也會切換改看 Young 門檻。</p>
            </div>
          </div>
          <div class="gc-grid-main">
            <div class="gc-stack-sm">
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="g-ty">Young GC 耗時</label><span class="gc-slider-val" data-gc="gv-ty">35 ms</span></div>
                <input type="range" class="gc-slider" data-gc-input="g-ty" data-gc="g-ty" min="10" max="80" step="5" value="35" />
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="g-tf">Full GC 耗時</label><span class="gc-slider-val" data-gc="gv-tf">180 ms</span></div>
                <input type="range" class="gc-slider" data-gc-input="g-tf" data-gc="g-tf" min="80" max="400" step="10" value="180" />
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="g-prior">前次 Full→前次 GC 累積量</label><span class="gc-slider-val" data-gc="gv-prior">60 MiB</span></div>
                <input type="range" class="gc-slider" data-gc-input="g-prior" data-gc="g-prior" min="10" max="120" step="5" value="60" />
              </div>
              <div class="gc-card-sub gc-stack-sm" style="gap:0.3rem;">
                <div class="gc-note">精確交叉點公式：<code class="gc-code">B_cross = B_prior × t_y / (t_f − t_y)</code></div>
                <div class="gc-mono" style="font-weight:700;color:var(--gc-primary);" data-gc="g-cross-readout">-</div>
                <div class="gc-note" data-gc="g-cross-desc"></div>
              </div>
            </div>
            <div>
              <div class="gc-legend-row" style="margin-bottom:0.45rem;">
                <span class="gc-legend-item"><span class="gc-swatch" style="background:var(--gc-c1)"></span>Young Throughput (MiB/s)</span>
                <span class="gc-legend-item"><span class="gc-swatch-dash" style="color:var(--gc-c4)"></span>Full Throughput (MiB/s)</span>
              </div>
              <canvas class="gc-canvas" data-gc="canvas-gen" style="height:245px;" aria-label="Young 與 Full GC 吞吐量交叉點曲線"></canvas>
            </div>
          </div>
        </div>
        <div class="gc-card gc-stack-sm">
          <div class="gc-card-head">
            <div>
              <div class="gc-heading-2" role="heading" aria-level="3">Native 雙進度盲區互動探針（以 2GB 門禁機門檻 41.0 MiB·s 為例）</div>
              <p class="gc-note">動手點看看：為何 <code class="gc-code">mmap</code> / ION / OpenCV Mat 在純待機 10 分鐘後依然不會被 Time-based GC 掃掉？</p>
            </div>
            <span class="gc-badge">門檻：41.0 MiB·s ｜ LMKD 警戒：512 MiB</span>
          </div>
          <div class="gc-presets">
            <button type="button" class="gc-action-btn" data-gc="btn-n-java">+16 MiB Java 物件配置</button>
            <button type="button" class="gc-action-btn" data-gc="btn-n-reg">+16 MiB NativeAllocationRegistry 通知</button>
            <button type="button" class="gc-action-btn gc-btn-danger" data-gc="btn-n-unreg">+64 MiB 未註冊 C++ mmap / ION / Mat</button>
            <button type="button" class="gc-action-btn gc-btn-primary" data-gc="btn-n-time">推進時間 +1.0 秒（純待機）</button>
            <button type="button" class="gc-action-btn" data-gc="btn-n-reset" style="color:var(--gc-muted);">重置</button>
          </div>
          <div class="gc-grid-3">
            <div class="gc-card-sub gc-stack-sm" style="gap:0.45rem;">
              <div class="gc-slider-row"><span style="font-weight:600;">Managed 積分進度</span><span class="gc-mono" data-gc="nv-m-val">0.0 / 41.0</span></div>
              <div class="gc-prog-track"><div class="gc-prog-bar" data-gc="nb-m" style="background:var(--gc-c1)"></div></div>
              <div class="gc-note gc-mono" data-gc="nv-m-bytes">死物件：0 MiB（純時間與 Java 檢查）</div>
            </div>
            <div class="gc-card-sub gc-stack-sm" style="gap:0.45rem;">
              <div class="gc-slider-row"><span style="font-weight:600;">已註冊 Native 積分進度</span><span class="gc-mono" data-gc="nv-nr-val">0.0 / 41.0</span></div>
              <div class="gc-prog-track"><div class="gc-prog-bar" data-gc="nb-nr" style="background:var(--gc-c3)"></div></div>
              <div class="gc-note gc-mono" data-gc="nv-nr-bytes">Native：0 MiB（僅通知時加總）</div>
            </div>
            <div class="gc-card-sub gc-stack-sm" style="gap:0.45rem;">
              <div class="gc-slider-row"><span style="font-weight:600;color:var(--gc-error);">隱形 Unregistered / ION</span><span class="gc-mono" data-gc="nv-nu-val">0 / 512 MiB</span></div>
              <div class="gc-prog-track"><div class="gc-prog-bar" data-gc="nb-nu" style="background:var(--gc-error)"></div></div>
              <div class="gc-note gc-mono" data-gc="nv-nu-bytes">ART 感知值：永遠 0 MiB</div>
            </div>
          </div>
          <div class="gc-card-sub gc-stack-sm" style="gap:0.4rem;">
            <div class="gc-slider-row"><span class="gc-slider-label" style="font-weight:600;">ART 觸發判決紀錄</span><span class="gc-mono" data-gc="n-clock">t = 0.0 s</span></div>
            <ul class="gc-log" data-gc="n-log"></ul>
          </div>
        </div>
      </div>
    </section>
    <!-- TAB 4: Waveform + CPU% + Memory PSI -->
    <section role="tabpanel" class="gc-panel" data-gc-panel="telemetry" hidden>
      <div class="gc-stack">
        <div class="gc-guide-bar">把 heap 波形換算成 CPU 負載與 Memory PSI 壓力。切「2GB 門禁機（未修）」看 PSI 越過 20% 警戒，再切「修完＋cost_factor 2.0×」看它掉回安全區。</div>
        <div class="gc-presets">
          <span class="gc-presets-label">實機預設：</span>
          <button type="button" class="gc-preset-btn" data-gc-preset="official_8g" data-active="true">官方 8GB 穩態（8 核）</button>
          <button type="button" class="gc-preset-btn" data-gc-preset="gate_2g_raw">2GB 門禁機（未修 184.6 MiB/s · 4 核）</button>
          <button type="button" class="gc-preset-btn" data-gc-preset="gate_2g_fixed">2GB 門禁機（修完＋cost_factor 2.0× · 4 核）</button>
          <button type="button" class="gc-preset-btn" data-gc-preset="burst_idle">背景爆發 2s 後純待機（8 核）</button>
        </div>
        <div class="gc-kpi-strip">
          <div class="gc-kpi-mini">
            <div class="gc-kpi-mini-label">平均 / 峰值 CPU%</div>
            <div class="gc-kpi-mini-val" data-gc="t4-kpi-cpu">-</div>
            <div class="gc-kpi-mini-sub" data-gc="t4-kpi-cpu-sub">-</div>
          </div>
          <div class="gc-kpi-mini">
            <div class="gc-kpi-mini-label">PSI some（峰值 / 60s avg10）</div>
            <div class="gc-kpi-mini-val" data-gc="t4-kpi-some">-</div>
            <div class="gc-kpi-mini-sub" data-gc="t4-kpi-some-sub">-</div>
          </div>
          <div class="gc-kpi-mini">
            <div class="gc-kpi-mini-label">PSI full（峰值 / 60s avg10）</div>
            <div class="gc-kpi-mini-val" data-gc="t4-kpi-full">-</div>
            <div class="gc-kpi-mini-sub" data-gc="t4-kpi-full-sub">-</div>
          </div>
          <div class="gc-kpi-mini">
            <div class="gc-kpi-mini-label">實際可用餘裕 &amp; LMKD 狀態</div>
            <div class="gc-kpi-mini-val" data-gc="t4-kpi-avail">-</div>
            <div class="gc-kpi-mini-sub" data-gc="t4-kpi-lmkd">-</div>
          </div>
        </div>
        <div class="gc-grid-main">
          <div class="gc-card gc-stack-sm">
            <div class="gc-card-head">
              <div class="gc-heading-2" role="heading" aria-level="3">系統與 GC 參數（與 Tab 1 雙向同步）</div>
              <span class="gc-badge" data-gc="t4-lmkd-badge">-</span>
            </div>
            <div class="gc-stack-sm">
              <div>
                <div class="gc-legend">CPU 核心數（影響 mutator / GC / kswapd 佔比）</div>
                <div class="gc-presets">
                  <button type="button" class="gc-core-btn" data-gc-cores="4">4 cores</button>
                  <button type="button" class="gc-core-btn" data-gc-cores="6">6 cores</button>
                  <button type="button" class="gc-core-btn" data-gc-cores="8" data-active="true">8 cores</button>
                </div>
              </div>
              <div class="gc-row-wrap">
                <label class="gc-check-label"><input type="checkbox" class="gc-check" data-gc="t4-compare" checked /><span>雙制對比（Time-based vs Utilization）</span></label>
                <label class="gc-check-label"><input type="checkbox" class="gc-check" data-gc="t4-fullscale" /><span>PSI 固定 0–100%（顯示 LMKD 20%/70%）</span></label>
              </div>
            </div>
            <fieldset class="gc-fieldset gc-note-sep">
              <legend class="gc-legend">配置模式</legend>
              <div class="gc-row-wrap">
                <label class="gc-check-label"><input type="radio" data-gc-bind="mode" value="steady" class="gc-radio" checked /><span>穩態持續（三角形）</span></label>
                <label class="gc-check-label"><input type="radio" data-gc-bind="mode" value="burst_idle" class="gc-radio" /><span>爆發 2s 後待機（矩形）</span></label>
              </div>
            </fieldset>
            <div class="gc-stack-sm">
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="t4-mem">MemTotal</label><span class="gc-slider-val" data-gc-val="mem">8192 MiB</span></div>
                <input type="range" class="gc-slider" data-gc-input="t4-mem" data-gc-bind="mem" min="1024" max="16384" step="512" value="8192" />
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="t4-dma">ION / DMA-BUF 鎖死</label><span class="gc-slider-val" data-gc-val="dma">0 MiB</span></div>
                <input type="range" class="gc-slider" data-gc-input="t4-dma" data-gc-bind="dma" min="0" max="1200" step="50" value="0" />
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="t4-live">存活 Heap（live）</label><span class="gc-slider-val" data-gc-val="live">100 MiB</span></div>
                <input type="range" class="gc-slider" data-gc-input="t4-live" data-gc-bind="live" min="8" max="180" step="2" value="100" />
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="t4-rate">配置速率 R</label><span class="gc-slider-val" data-gc-val="rate">2.0 MiB/s</span></div>
                <input type="range" class="gc-slider" data-gc-input="t4-rate" data-gc-bind="rate" min="0.5" max="200" step="0.5" value="2.0" />
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="t4-gccpu">單次 GC CPU 耗時</label><span class="gc-slider-val" data-gc-val="gccpuMs">200 ms</span></div>
                <input type="range" class="gc-slider" data-gc-input="t4-gccpu" data-gc-bind="gccpuMs" min="10" max="400" step="5" value="200" />
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="t4-cf">cost_factor</label><span class="gc-slider-val" data-gc-val="cf">1.0×</span></div>
                <input type="range" class="gc-slider" data-gc-input="t4-cf" data-gc-bind="cf" min="0.5" max="4.0" step="0.1" value="1.0" />
              </div>
              <div>
                <div class="gc-slider-row"><label class="gc-slider-label" data-gc-label="t4-gl">growth_limit</label><span class="gc-slider-val" data-gc-val="gl">256 MiB</span></div>
                <input type="range" class="gc-slider" data-gc-input="t4-gl" data-gc-bind="gl" min="64" max="512" step="16" value="256" />
              </div>
            </div>
            <div class="gc-row-wrap gc-note-sep">
              <label class="gc-check-label"><input type="checkbox" class="gc-check" data-gc-bind="fg" checked /><span>前景 App</span></label>
              <label class="gc-check-label"><input type="checkbox" class="gc-check" data-gc-bind="lowram" /><span>low_ram=true</span></label>
            </div>
            <div class="gc-causal-box" data-gc="t4-insight"></div>
          </div>
          <div class="gc-stack">
            <div class="gc-card gc-stack-sm">
              <div class="gc-card-head" style="margin-bottom:0.2rem;">
                <div>
                  <div class="gc-heading-2" role="heading" aria-level="3">Chart A — 實際 Heap 波形與 STW 撞牆點（MiB）</div>
                  <p class="gc-note">呈現 60 秒內 <code class="gc-code">live + dead</code> 變化；紅色菱形標記撞上 <code class="gc-code">growth_limit</code> 觸發的 STW Alloc-Block。</p>
                </div>
              </div>
              <div class="gc-legend-row">
                <span class="gc-legend-item"><span class="gc-swatch" style="background:var(--gc-c1)"></span>Time-based Heap</span>
                <span class="gc-legend-item"><span class="gc-swatch-dash" style="color:var(--gc-c4)"></span>Utilization Heap</span>
                <span class="gc-legend-item"><span class="gc-swatch-dash" style="color:var(--gc-error)"></span>growth_limit / STW</span>
              </div>
              <canvas class="gc-canvas" data-gc="canvas-t4-wave" style="height:200px;" aria-label="60 秒實際 Heap 波形與 STW 標記圖"></canvas>
            </div>
            <div class="gc-card gc-stack-sm">
              <div class="gc-card-head" style="margin-bottom:0.2rem;">
                <div>
                  <div class="gc-heading-2" role="heading" aria-level="3">Chart B — 即時系統與 GC CPU 使用率（% · 0.5s EMA）</div>
                  <p class="gc-note">拆解 App Mutator 配置開銷、GC 執行緒（<code class="gc-code">nice +4</code> + barrier/CMC）與 <code class="gc-code">kswapd</code>/ZRAM 壓縮負擔。</p>
                </div>
              </div>
              <div class="gc-legend-row">
                <span class="gc-legend-item"><span class="gc-swatch" style="background:var(--gc-c1)"></span>Time-based Total CPU%</span>
                <span class="gc-legend-item"><span class="gc-swatch" style="background:var(--gc-c3)"></span>Time-based GC + kswapd 開銷%</span>
                <span class="gc-legend-item"><span class="gc-swatch-dash" style="color:var(--gc-c4)"></span>Utilization Total CPU%</span>
              </div>
              <canvas class="gc-canvas" data-gc="canvas-t4-cpu" style="height:195px;" aria-label="60 秒即時系統與 GC CPU 使用率圖"></canvas>
            </div>
            <div class="gc-card gc-stack-sm">
              <div class="gc-card-head" style="margin-bottom:0.2rem;">
                <div>
                  <div class="gc-heading-2" role="heading" aria-level="3">Chart C — Linux /proc/pressure/memory PSI（some / full · 10s avg10）</div>
                  <p class="gc-note">依實際可用記憶體水位飽和度、ZRAM 配置抖動與 STW 阻塞推算 <code class="gc-code">some</code>（單任務卡頓）與 <code class="gc-code">full</code>（全系統停擺）10 秒指數移動平均。</p>
                </div>
              </div>
              <div class="gc-legend-row">
                <span class="gc-legend-item"><span class="gc-swatch" style="background:var(--gc-c1)"></span>TB PSI some avg10</span>
                <span class="gc-legend-item"><span class="gc-swatch" style="background:var(--gc-error)"></span>TB PSI full avg10</span>
                <span class="gc-legend-item"><span class="gc-swatch-dash" style="color:var(--gc-c4)"></span>UT PSI some avg10</span>
              </div>
              <canvas class="gc-canvas" data-gc="canvas-t4-psi" style="height:210px;" aria-label="Linux Memory PSI some 與 full avg10 變化圖"></canvas>
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>
  <footer class="gc-footer">
    <span>模型依據：AOSP <code class="gc-code">android-17.0.0_r2</code>（<code class="gc-code">time_based_gc_trigger.cc</code>、<code class="gc-code">runtime.cc</code>）與 Linux <code class="gc-code">kernel/sched/psi.c</code>（dt = 0.02s）。</span>
    <span>注意：實機另受 <code class="gc-code">ProactiveGcRequested</code>、CMC/CC 協助執行緒與系統背景行程數影響。</span>
  </footer>
<script>
(function () {
  'use strict';
  const PRESETS = {
    official_8g: { mem: 8192, dma: 0, live: 100, rate: 2.0, gccpuMs: 200, cf: 1.0, gl: 256, mode: 'steady', fg: true, lowram: false, cores: 8 },
    gate_2g_raw: { mem: 2048, dma: 650, live: 32, rate: 184.6, gccpuMs: 40, cf: 1.0, gl: 192, mode: 'steady', fg: true, lowram: true, cores: 4 },
    gate_2g_fixed: { mem: 2048, dma: 650, live: 32, rate: 5.0, gccpuMs: 40, cf: 2.0, gl: 192, mode: 'steady', fg: true, lowram: true, cores: 4 },
    burst_idle: { mem: 8192, dma: 0, live: 60, rate: 30.0, gccpuMs: 200, cf: 1.0, gl: 256, mode: 'burst_idle', fg: false, lowram: false, cores: 8 },
  };
  function clamp(lo, hi, v) {
    return Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
  }
  function computeLegacyConfig(p) {
    const isLowTier = p.mem <= 2048 || p.lowram;
    const minFree = isLowTier ? 0.5 : 8;
    const maxFree = isLowTier ? 8 : 32;
    const util = 0.5;
    const fgMult = p.fg ? (p.lowram ? 2 : 3) : 1;
    const rawDelta = p.live * (1.0 / util - 1.0);
    let regime = 'heaptargetutilization';
    let clamped = rawDelta;
    if (rawDelta < minFree) { clamped = minFree; regime = 'heapminfree'; }
    else if (rawDelta > maxFree) { clamped = maxFree; regime = 'heapmaxfree'; }
    const delta = clamped * fgMult;
    let target = p.live + delta;
    if (target > p.gl) { target = p.gl; regime = 'heapgrowthlimit'; }
    return { minFree, maxFree, util, fgMult, delta, target, regime };
  }
  function runFullSimulation(rawP) {
    const p = {
      mem: Math.max(512, Number(rawP.mem) || 8192),
      dma: rawP.dma !== undefined ? Math.max(0, Number(rawP.dma)) : 0,
      live: Math.max(4, Number(rawP.live) || 100),
      rate: Math.max(0.1, Number(rawP.rate) || 2.0),
      gccpuMs: Math.max(5, Number(rawP.gccpuMs) || 200),
      cf: Math.max(0.1, Number(rawP.cf) || 1.0),
      gl: Math.max(32, Number(rawP.gl) || 256),
      mode: rawP.mode === 'burst_idle' ? 'burst_idle' : 'steady',
      fg: Boolean(rawP.fg),
      lowram: Boolean(rawP.lowram),
      cores: [4, 6, 8].includes(Number(rawP.cores)) ? Number(rawP.cores) : (rawP.lowram || Number(rawP.mem) <= 2048 ? 4 : 8),
    };
    const T = 60.0;
    const dt = 0.02;
    const steps = Math.round(T / dt);
    const effMem = p.mem / p.cf;
    const gcCpuS = p.gccpuMs / 1000;
    const threshold = 0.5 * gcCpuS * effMem;
    const legacy = computeLegacyConfig(p);
    const effectiveLive = Math.min(p.live, p.gl - 4);
    const burstEnd = 2.0;
    // Telemetry system capacity constants
    const realAvail = Math.max(256, p.mem - p.dma);
    const sysFloor = Math.min(realAvail * 0.55, 220 + 0.08 * p.mem);
    const headroom = Math.max(64, realAvail - sysFloor);
    const nCores = p.cores;
    const gcWallS = Math.max(dt, gcCpuS * (p.lowram ? 1.35 : 1.1));
    const gcCores = Math.min(1.3, (gcCpuS / gcWallS) * 1.15);
    const lowRamAmp = p.lowram ? 2.2 : 1.0;
    const allocCostPerMiB = p.lowram ? 0.0085 : 0.0035;
    const alphaCpu = 1 - Math.exp(-dt / 0.5);
    const alpha10 = 1 - Math.exp(-dt / 10.0);
    const tbTrace = [];
    const utTrace = [];
    const targetCurve = [];
    const tbCheckDots = [];
    const tbStwMarkers = [];
    const utStwMarkers = [];
    const telemetryTrace = [];
    let tbDead = 0, tbProg = 0, tbLastGcT = 0, tbGcCount = 0, tbPeakDead = 0, tbCapHits = 0, tbFirstGcIdx = -1;
    let nextCheckT = null;
    let utDead = 0, utGcCount = 0, utPeakDead = 0, utCapHits = 0;
    let tbGcRemainingS = 0, tbStwRemainingS = 0;
    let utGcRemainingS = 0, utStwRemainingS = 0;
    let tbCpuSmooth = 0, tbOverheadSmooth = 0;
    let utCpuSmooth = 0, utOverheadSmooth = 0;
    let tbSomeAvg10 = 0, tbFullAvg10 = 0;
    let utSomeAvg10 = 0, utFullAvg10 = 0;
    let tbCpuSum = 0, tbPeakCpu = 0, tbOverheadSum = 0, tbPeakOverhead = 0;
    let utCpuSum = 0, utPeakCpu = 0;
    let tbPsiSomeMax = 0, tbPsiFullMax = 0;
    let utPsiSomeMax = 0, utPsiFullMax = 0;
    // Initial point t = 0
    tbTrace.push({ t: 0, heap: effectiveLive, dead: 0 });
    utTrace.push({ t: 0, heap: effectiveLive, dead: 0 });
    telemetryTrace.push({
      t: 0,
      tbHeap: effectiveLive, utHeap: effectiveLive,
      tbCpu: 0, tbOverhead: 0, utCpu: 0, utOverhead: 0,
      tbSome: 0, tbFull: 0, utSome: 0, utFull: 0,
      tbSInst: 0, tbFInst: 0, utSInst: 0, utFInst: 0,
    });
    for (let i = 0; i < steps; i++) {
      const t = i * dt;
      const tNext = (i + 1) * dt;
      const rNow = (p.mode === 'burst_idle' && t > burstEnd) ? 0 : p.rate;
      if (tbGcCount === 0 && t > 0.04) {
        const elapsed = t - tbLastGcT;
        const estDead = (p.mode === 'burst_idle' && t > burstEnd)
          ? Math.max(0, (threshold - 0.5 * (p.rate * burstEnd) * burstEnd) / Math.max(elapsed - burstEnd, 0.05))
          : threshold / (0.5 * elapsed);
        targetCurve.push({ t, target: Math.min(p.gl + 20, effectiveLive + estDead) });
      }
      const prevTbDead = tbDead;
      tbDead += rNow * dt;
      utDead += rNow * dt;
      if (tbDead > tbPeakDead) tbPeakDead = tbDead;
      if (utDead > utPeakDead) utPeakDead = utDead;
      tbProg += 0.5 * (prevTbDead + tbDead) * dt;
      if (p.mode === 'burst_idle' && t > burstEnd && tbGcCount === 0 && tbDead > 0.5) {
        if (nextCheckT === null) nextCheckT = burstEnd + Math.min(1.5, Math.max(0.6, (threshold - tbProg) / tbDead * 0.45));
        if (t >= nextCheckT) {
          tbCheckDots.push({ t, heap: effectiveLive + tbDead });
          const remT = Math.max(0.25, (threshold - tbProg) / tbDead);
          nextCheckT = t + Math.max(0.45, remT * 0.45);
        }
      }
      // Compute memory pressure & latch ceiling hit BEFORE GC resets dead=0
      const tbAppMem = effectiveLive + tbDead;
      const tbSat = Math.max(0, tbAppMem / headroom);
      const tbW = Math.max(0, tbSat - 0.14);
      const tbReclaimP = 2.8 * Math.pow(tbW, 1.45);
      const tbChurnP = (rNow / Math.max(64, headroom)) * lowRamAmp * 1.15;
      const tbIsCapHit = tbAppMem >= p.gl;
      const utAppMem = effectiveLive + utDead;
      const utSat = Math.max(0, utAppMem / headroom);
      const utW = Math.max(0, utSat - 0.14);
      const utReclaimP = 2.8 * Math.pow(utW, 1.45);
      const utChurnP = (rNow / Math.max(64, headroom)) * lowRamAmp * 1.15;
      const utIsCapHit = rNow > 0 && utAppMem >= p.gl;
      // Record heap trace BEFORE reset so sawtooth peaks are sharp and align with GC start
      tbTrace.push({ t: tNext, heap: tbAppMem, dead: tbDead });
      utTrace.push({ t: tNext, heap: utAppMem, dead: utDead });
      const tbHeapSnap = tbAppMem;
      const utHeapSnap = utAppMem;
      if (tbProg >= threshold || tbIsCapHit) {
        if (tbIsCapHit) {
          tbCapHits++;
          tbStwRemainingS = Math.max(tbStwRemainingS, gcWallS);
          tbStwMarkers.push({ t: tNext, heap: Math.min(p.gl, tbAppMem) });
        }
        if (tbFirstGcIdx === -1) tbFirstGcIdx = tbTrace.length - 1;
        tbGcCount++;
        tbGcRemainingS = Math.max(tbGcRemainingS, gcWallS);
        tbDead = 0;
        tbProg = 0;
        tbLastGcT = tNext;
        nextCheckT = null;
        tbTrace.push({ t: tNext, heap: effectiveLive, dead: 0 });
      }
      if (rNow > 0 && utAppMem >= legacy.target) {
        if (utIsCapHit) {
          utCapHits++;
          utStwRemainingS = Math.max(utStwRemainingS, gcWallS);
          utStwMarkers.push({ t: tNext, heap: Math.min(p.gl, utAppMem) });
        }
        utGcCount++;
        utGcRemainingS = Math.max(utGcRemainingS, gcWallS);
        utDead = 0;
        utTrace.push({ t: tNext, heap: effectiveLive, dead: 0 });
      }
      // Time-based CPU & PSI
      const tbActiveFrac = clamp(0, 1, tbGcRemainingS / dt);
      const tbStwFrac = clamp(0, 1, tbStwRemainingS / dt);
      const tbGcCpuInst = tbActiveFrac * (gcCores / nCores) * 100;
      const tbAppCpuInst = 100 * Math.min(0.85, (rNow * allocCostPerMiB) / nCores);
      const tbKswapdCpuInst = 100 * Math.min(0.60, (0.32 * tbReclaimP + 0.18 * tbChurnP) / Math.sqrt(nCores / 4));
      const tbCpuRaw = clamp(0, 100, tbAppCpuInst + tbGcCpuInst + tbKswapdCpuInst);
      const tbOverheadRaw = clamp(0, tbCpuRaw, tbGcCpuInst + tbKswapdCpuInst);
      tbCpuSmooth = clamp(0, 100, tbCpuSmooth * (1 - alphaCpu) + tbCpuRaw * alphaCpu);
      tbOverheadSmooth = clamp(0, tbCpuSmooth, tbOverheadSmooth * (1 - alphaCpu) + tbOverheadRaw * alphaCpu);
      const tbGcStall = tbStwFrac > 0 ? 0.42 * tbStwFrac : (tbActiveFrac > 0 ? 0.04 * tbActiveFrac * (p.gccpuMs / 200) : 0);
      const tbDrive = 0.65 * tbReclaimP + 0.95 * tbChurnP + tbGcStall;
      const tbSInst = clamp(0, 100, 100 * (1 - Math.exp(-tbDrive)));
      const tbThrash = clamp(0, 1, 0.45 * Math.min(1, tbSat / 0.65) + 0.45 * Math.min(1, tbChurnP / 0.40) + 0.35 * tbStwFrac);
      const tbFullRatio = clamp(0, 0.85, 0.05 + 0.65 * tbThrash);
      const tbFInst = clamp(0, tbSInst, tbSInst * tbFullRatio);
      tbSomeAvg10 = clamp(0, 100, tbSomeAvg10 * (1 - alpha10) + tbSInst * alpha10);
      tbFullAvg10 = clamp(0, tbSomeAvg10, tbFullAvg10 * (1 - alpha10) + tbFInst * alpha10);
      tbGcRemainingS = Math.max(0, tbGcRemainingS - dt);
      tbStwRemainingS = Math.max(0, tbStwRemainingS - dt);
      // Utilization-based CPU & PSI
      const utActiveFrac = clamp(0, 1, utGcRemainingS / dt);
      const utStwFrac = clamp(0, 1, utStwRemainingS / dt);
      const utGcCpuInst = utActiveFrac * (gcCores / nCores) * 100;
      const utAppCpuInst = 100 * Math.min(0.85, (rNow * allocCostPerMiB) / nCores);
      const utKswapdCpuInst = 100 * Math.min(0.60, (0.32 * utReclaimP + 0.18 * utChurnP) / Math.sqrt(nCores / 4));
      const utCpuRaw = clamp(0, 100, utAppCpuInst + utGcCpuInst + utKswapdCpuInst);
      const utOverheadRaw = clamp(0, utCpuRaw, utGcCpuInst + utKswapdCpuInst);
      utCpuSmooth = clamp(0, 100, utCpuSmooth * (1 - alphaCpu) + utCpuRaw * alphaCpu);
      utOverheadSmooth = clamp(0, utCpuSmooth, utOverheadSmooth * (1 - alphaCpu) + utOverheadRaw * alphaCpu);
      const utGcStall = utStwFrac > 0 ? 0.42 * utStwFrac : (utActiveFrac > 0 ? 0.04 * utActiveFrac * (p.gccpuMs / 200) : 0);
      const utDrive = 0.65 * utReclaimP + 0.95 * utChurnP + utGcStall;
      const utSInst = clamp(0, 100, 100 * (1 - Math.exp(-utDrive)));
      const utThrash = clamp(0, 1, 0.45 * Math.min(1, utSat / 0.65) + 0.45 * Math.min(1, utChurnP / 0.40) + 0.35 * utStwFrac);
      const utFullRatio = clamp(0, 0.85, 0.05 + 0.65 * utThrash);
      const utFInst = clamp(0, utSInst, utSInst * utFullRatio);
      utSomeAvg10 = clamp(0, 100, utSomeAvg10 * (1 - alpha10) + utSInst * alpha10);
      utFullAvg10 = clamp(0, utSomeAvg10, utFullAvg10 * (1 - alpha10) + utFInst * alpha10);
      utGcRemainingS = Math.max(0, utGcRemainingS - dt);
      utStwRemainingS = Math.max(0, utStwRemainingS - dt);
      // Accumulate KPIs
      tbCpuSum += tbCpuRaw;
      if (tbCpuSmooth > tbPeakCpu) tbPeakCpu = tbCpuSmooth;
      tbOverheadSum += tbOverheadRaw;
      if (tbOverheadSmooth > tbPeakOverhead) tbPeakOverhead = tbOverheadSmooth;
      utCpuSum += utCpuRaw;
      if (utCpuSmooth > utPeakCpu) utPeakCpu = utCpuSmooth;
      if (tbSomeAvg10 > tbPsiSomeMax) tbPsiSomeMax = tbSomeAvg10;
      if (tbFullAvg10 > tbPsiFullMax) tbPsiFullMax = tbFullAvg10;
      if (utSomeAvg10 > utPsiSomeMax) utPsiSomeMax = utSomeAvg10;
      if (utFullAvg10 > utPsiFullMax) utPsiFullMax = utFullAvg10;
      // Sample every 0.1s (5 steps) for crisp Chart A/B/C rendering and testing
      if ((i + 1) % 5 === 0) {
        telemetryTrace.push({
          t: tNext,
          tbHeap: tbHeapSnap,
          utHeap: utHeapSnap,
          tbCpu: tbCpuSmooth,
          tbOverhead: tbOverheadSmooth,
          utCpu: utCpuSmooth,
          utOverhead: utOverheadSmooth,
          tbSome: tbSomeAvg10,
          tbFull: tbFullAvg10,
          utSome: utSomeAvg10,
          utFull: utFullAvg10,
          tbSInst,
          tbFInst,
          utSInst,
          utFInst,
        });
      }
    }
    const tGcTheo = Math.sqrt((gcCpuS * effMem) / p.rate);
    const peakTheo = p.rate * tGcTheo;
    const cpuPctTb = p.mode === 'steady'
      ? (tbGcCount > 0 ? (tbGcCount * gcCpuS / T) * 100 : (gcCpuS / tGcTheo) * 100)
      : (tbGcCount * gcCpuS / T) * 100;
    const cpuPctUt = (utGcCount * gcCpuS / T) * 100;
    const firstCycleEndT = tbFirstGcIdx !== -1 ? tbTrace[tbFirstGcIdx].t : T;
    return {
      T, params: p, effMem, realAvail, headroom, gcCpuS, threshold, legacy, effectiveLive, burstEnd,
      tbTrace, utTrace, targetCurve, tbCheckDots, tbStwMarkers, utStwMarkers, telemetryTrace,
      tbGcCount, utGcCount, tbPeakDead, utPeakDead, utEndDead: utDead,
      tGcTheo, peakTheo, cpuPctTb, cpuPctUt, tbCapHits, utCapHits, firstCycleEndT,
      tbAvgCpu: tbCpuSum / steps, tbPeakCpu, tbAvgOverhead: tbOverheadSum / steps, tbPeakOverhead,
      utAvgCpu: utCpuSum / steps, utPeakCpu,
      tbPsiSomeMax, tbPsiSomeEnd: tbSomeAvg10, tbPsiFullMax, tbPsiFullEnd: tbFullAvg10,
      utPsiSomeMax, utPsiSomeEnd: utSomeAvg10, utPsiFullMax, utPsiFullEnd: utFullAvg10,
    };
  }
  window.__boochGcSimMath = { PRESETS, computeLegacyConfig, runFullSimulation };
  function initSimulator(root) {
    if (!root || root.dataset.gcInitialized === '1') return;
    root.dataset.gcInitialized = '1';
    const instId = Math.random().toString(36).slice(2, 7);
    const q = (sel) => root.querySelector(sel);
    const qa = (sel) => Array.from(root.querySelectorAll(sel));
    // Assign unique IDs for label/input accessibility
    qa('[data-gc-input]').forEach((inp) => {
      const key = inp.dataset.gcInput;
      const uid = 'gc-' + instId + '-' + key;
      inp.id = uid;
      const lbl = q('[data-gc-label="' + key + '"]');
      if (lbl) lbl.setAttribute('for', uid);
    });
    // State synced between Tab 1 & Tab 4
    const state = { ...PRESETS.official_8g, activePreset: 'official_8g' };
    function getPalette() {
      const cs = getComputedStyle(root);
      const pick = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
      return {
        fg: pick('--gc-fg', '#E7EAE5'),
        muted: pick('--gc-muted', '#969E98'),
        border: pick('--gc-border', 'rgba(231,234,229,0.16)'),
        card: pick('--gc-card', '#191E1C'),
        bg: pick('--gc-bg', '#141817'),
        primary: pick('--gc-primary', '#D6856A'),
        c1: pick('--gc-c1', '#D6856A'),
        c2: pick('--gc-c2', '#8FB395'),
        c3: pick('--gc-c3', '#EAB308'),
        c4: pick('--gc-c4', '#60A5FA'),
        c5: pick('--gc-c5', '#C084FC'),
        success: pick('--gc-success', '#8FB395'),
        warning: pick('--gc-warning', '#F59E0B'),
        error: pick('--gc-error', '#F87171'),
      };
    }
    function syncSlider(el) {
      el.style.setProperty('--attr-min', el.min || '0');
      el.style.setProperty('--attr-max', el.max || '100');
      el.style.setProperty('--control-value', el.value);
    }
    function setupCanvas(canvas) {
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(240, Math.floor(rect.width || canvas.parentElement?.clientWidth || 300));
      const h = Math.max(150, Math.floor(rect.height || parseInt(canvas.style.height, 10) || 240));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { ctx, w, h };
    }
    // Tabs
    const tabs = qa('[role="tab"]');
    const panels = qa('[role="tabpanel"]');
    function selectTab(selected, shouldFocus) {
      tabs.forEach((tab, idx) => {
        const active = tab === selected;
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
        const panel = panels[idx];
        if (active) {
          panel.removeAttribute('hidden');
          panel.setAttribute('tabindex', '0');
        } else {
          panel.hidden = true;
          panel.removeAttribute('tabindex');
        }
      });
      if (shouldFocus) {
        selected.focus();
        selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      renderAll();
      requestAnimationFrame(renderAll);
    }
    tabs.forEach((tab, idx) => {
      tab.addEventListener('click', () => selectTab(tab, false));
      tab.addEventListener('keydown', (e) => {
        let nextIdx = -1;
        if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = tabs.length - 1;
        if (nextIdx !== -1) {
          e.preventDefault();
          selectTab(tabs[nextIdx], true);
        }
      });
    });
    function syncControlsFromState() {
      const formatters = {
        mem: (v) => v + ' MiB',
        dma: (v) => v + ' MiB',
        live: (v) => v + ' MiB',
        rate: (v) => Number(v).toFixed(1) + ' MiB/s',
        gccpuMs: (v) => v + ' ms',
        cf: (v) => Number(v).toFixed(1) + '×',
        gl: (v) => v + ' MiB',
      };
      qa('[data-gc-bind]').forEach((el) => {
        const key = el.dataset.gcBind;
        if (el.type === 'radio') {
          el.checked = state[key] === el.value;
        } else if (el.type === 'checkbox') {
          el.checked = Boolean(state[key]);
        } else {
          el.value = String(state[key]);
          syncSlider(el);
          if (formatters[key]) el.setAttribute('aria-valuetext', formatters[key](state[key]));
        }
      });
      Object.entries(formatters).forEach(([key, fmt]) => {
        qa('[data-gc-val="' + key + '"]').forEach((span) => {
          span.textContent = fmt(state[key]);
        });
      });
      qa('[data-gc-preset]').forEach((btn) => {
        btn.dataset.active = btn.dataset.gcPreset === state.activePreset ? 'true' : 'false';
      });
      qa('[data-gc-cores]').forEach((btn) => {
        btn.dataset.active = Number(btn.dataset.gcCores) === state.cores ? 'true' : 'false';
      });
    }
    function applyPreset(name) {
      const pre = PRESETS[name];
      if (!pre) return;
      Object.assign(state, pre, { activePreset: name });
      renderS1AndT4();
    }
    qa('[data-gc-bind]').forEach((el) => {
      const evt = el.type === 'range' ? 'input' : 'change';
      el.addEventListener(evt, () => {
        const key = el.dataset.gcBind;
        if (el.type === 'radio') {
          if (el.checked) state[key] = el.value;
        } else if (el.type === 'checkbox') {
          state[key] = el.checked;
        } else {
          state[key] = Number(el.value);
        }
        state.activePreset = '';
        renderS1AndT4();
      });
    });
    qa('[data-gc-preset]').forEach((btn) => {
      btn.addEventListener('click', () => applyPreset(btn.dataset.gcPreset));
    });
    qa('[data-gc-cores]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.cores = Number(btn.dataset.gcCores);
        renderS1AndT4();
      });
    });
    const t4CompareEl = q('[data-gc="t4-compare"]');
    const t4FullScaleEl = q('[data-gc="t4-fullscale"]');
    if (t4CompareEl) t4CompareEl.addEventListener('change', () => renderS1AndT4());
    if (t4FullScaleEl) t4FullScaleEl.addEventListener('change', () => renderS1AndT4());
    function drawSawtooth(sim) {
      const canvas = q('[data-gc="canvas-sawtooth"]');
      if (!canvas || canvas.offsetParent === null) return;
      const { ctx, w, h } = setupCanvas(canvas);
      const pal = getPalette();
      const p = sim.params;
      ctx.clearRect(0, 0, w, h);
      const pad = { l: 48, r: 14, t: 24, b: 28 };
      const pw = w - pad.l - pad.r;
      const ph = h - pad.t - pad.b;
      const maxY = Math.max(p.gl * 1.08, sim.legacy.target * 1.12, sim.effectiveLive + sim.tbPeakDead * 1.15, 100);
      const xOf = (t) => pad.l + (t / sim.T) * pw;
      const yOf = (mb) => pad.t + ph - (clamp(0, maxY, mb) / maxY) * ph;
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const val = (maxY / 4) * i;
        const y = yOf(val);
        ctx.beginPath();
        ctx.globalAlpha = 0.55;
        ctx.moveTo(pad.l, y);
        ctx.lineTo(pad.l + pw, y);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillText(String(Math.round(val)), pad.l - 6, y);
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (let t = 0; t <= 60; t += 10) ctx.fillText(t + 's', xOf(t), pad.t + ph + 7);
      ctx.save();
      ctx.strokeStyle = pal.error;
      ctx.globalAlpha = 0.65;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.l, yOf(p.gl));
      ctx.lineTo(pad.l + pw, yOf(p.gl));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = pal.error;
      ctx.globalAlpha = 0.9;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText('growth_limit ' + p.gl + ' MiB', pad.l + pw - 4, yOf(p.gl) - 3);
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = pal.muted;
      ctx.globalAlpha = 0.5;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(pad.l, yOf(sim.effectiveLive));
      ctx.lineTo(pad.l + pw, yOf(sim.effectiveLive));
      ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.fillStyle = pal.c1;
      ctx.globalAlpha = 0.16;
      ctx.beginPath();
      ctx.moveTo(xOf(0), yOf(sim.effectiveLive));
      for (const pt of sim.tbTrace) {
        if (pt.t > sim.firstCycleEndT) break;
        ctx.lineTo(xOf(pt.t), yOf(pt.heap));
      }
      ctx.lineTo(xOf(sim.firstCycleEndT), yOf(sim.effectiveLive));
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      if (sim.targetCurve.length > 1) {
        ctx.save();
        ctx.strokeStyle = pal.c2;
        ctx.lineWidth = 1.75;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        let started = false;
        for (const pt of sim.targetCurve) {
          if (pt.target > maxY * 0.99) continue;
          const x = xOf(pt.t), y = yOf(pt.target);
          if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      }
      ctx.save();
      ctx.strokeStyle = pal.c4;
      ctx.lineWidth = 1.65;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      sim.utTrace.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(xOf(pt.t), yOf(pt.heap));
        else ctx.lineTo(xOf(pt.t), yOf(pt.heap));
      });
      ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = pal.c1;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      sim.tbTrace.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(xOf(pt.t), yOf(pt.heap));
        else ctx.lineTo(xOf(pt.t), yOf(pt.heap));
      });
      ctx.stroke();
      ctx.restore();
      if (sim.tbCheckDots.length > 0) {
        ctx.save();
        ctx.fillStyle = pal.c3;
        for (const pt of sim.tbCheckDots) {
          const x = xOf(pt.t), y = yOf(pt.heap);
          ctx.beginPath();
          ctx.moveTo(x, y - 5); ctx.lineTo(x + 5, y); ctx.lineTo(x, y + 5); ctx.lineTo(x - 5, y);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('MiB', pad.l, 3);
    }
    function drawT4Charts(sim) {
      const compare = t4CompareEl ? t4CompareEl.checked : true;
      const fullPsiScale = t4FullScaleEl ? t4FullScaleEl.checked : false;
      const pal = getPalette();
      const p = sim.params;
      const tr = sim.telemetryTrace;
      // Chart A: Waveform + STW markers
      const cWave = q('[data-gc="canvas-t4-wave"]');
      if (cWave && cWave.offsetParent !== null) {
        const { ctx, w, h } = setupCanvas(cWave);
        ctx.clearRect(0, 0, w, h);
        const pad = { l: 48, r: 14, t: 24, b: 24 };
        const pw = w - pad.l - pad.r;
        const ph = h - pad.t - pad.b;
        const maxY = Math.max(p.gl * 1.1, sim.effectiveLive + sim.tbPeakDead * 1.15, compare ? sim.effectiveLive + sim.utPeakDead * 1.15 : 0, 80);
        const xOf = (t) => pad.l + (t / sim.T) * pw;
        const yOf = (v) => pad.t + ph - (clamp(0, maxY, v) / maxY) * ph;
        ctx.strokeStyle = pal.border;
        ctx.fillStyle = pal.muted;
        ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let i = 0; i <= 4; i++) {
          const v = (maxY / 4) * i;
          const y = yOf(v);
          ctx.beginPath(); ctx.globalAlpha = 0.55; ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + pw, y); ctx.stroke();
          ctx.globalAlpha = 1; ctx.fillText(String(Math.round(v)), pad.l - 6, y);
        }
        ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        for (let t = 0; t <= 60; t += 10) ctx.fillText(t + 's', xOf(t), pad.t + ph + 5);
        ctx.save();
        ctx.strokeStyle = pal.error; ctx.globalAlpha = 0.65; ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(pad.l, yOf(p.gl)); ctx.lineTo(pad.l + pw, yOf(p.gl)); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = pal.error; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
        ctx.fillText('growth_limit ' + p.gl + ' MiB', pad.l + pw - 4, yOf(p.gl) - 2);
        ctx.restore();
        ctx.save();
        ctx.strokeStyle = pal.muted; ctx.globalAlpha = 0.45; ctx.setLineDash([2, 3]);
        ctx.beginPath(); ctx.moveTo(pad.l, yOf(sim.effectiveLive)); ctx.lineTo(pad.l + pw, yOf(sim.effectiveLive)); ctx.stroke();
        ctx.restore();
        if (compare) {
          ctx.save();
          ctx.strokeStyle = pal.c4; ctx.lineWidth = 1.6; ctx.globalAlpha = 0.8; ctx.setLineDash([5, 3]);
          ctx.beginPath();
          sim.utTrace.forEach((pt, idx) => {
            if (idx === 0) ctx.moveTo(xOf(pt.t), yOf(pt.heap)); else ctx.lineTo(xOf(pt.t), yOf(pt.heap));
          });
          ctx.stroke();
          ctx.restore();
        }
        ctx.save();
        ctx.strokeStyle = pal.c1; ctx.lineWidth = 2.1;
        ctx.beginPath();
        sim.tbTrace.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(xOf(pt.t), yOf(pt.heap)); else ctx.lineTo(xOf(pt.t), yOf(pt.heap));
        });
        ctx.stroke();
        ctx.restore();
        if (sim.tbStwMarkers.length > 0) {
          ctx.save();
          ctx.fillStyle = pal.error;
          for (const mk of sim.tbStwMarkers) {
            const x = xOf(mk.t), y = yOf(mk.heap);
            ctx.beginPath();
            ctx.moveTo(x, y - 5); ctx.lineTo(x + 5, y); ctx.lineTo(x, y + 5); ctx.lineTo(x - 5, y);
            ctx.closePath(); ctx.fill();
          }
          ctx.restore();
        }
        if (compare && sim.utStwMarkers.length > 0) {
          ctx.save();
          ctx.strokeStyle = pal.warning;
          ctx.lineWidth = 1.5;
          for (const mk of sim.utStwMarkers) {
            const x = xOf(mk.t), y = yOf(mk.heap);
            ctx.beginPath();
            ctx.arc(x, y, 4, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.restore();
        }
        ctx.fillStyle = pal.muted; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText('MiB', pad.l, 3);
      }
      // Chart B: CPU%
      const cCpu = q('[data-gc="canvas-t4-cpu"]');
      if (cCpu && cCpu.offsetParent !== null) {
        const { ctx, w, h } = setupCanvas(cCpu);
        ctx.clearRect(0, 0, w, h);
        const pad = { l: 48, r: 14, t: 24, b: 24 };
        const pw = w - pad.l - pad.r;
        const ph = h - pad.t - pad.b;
        const rawMaxCpu = Math.max(10, sim.tbPeakCpu, compare ? sim.utPeakCpu : 0);
        const maxY = Math.min(100, Math.ceil((rawMaxCpu * 1.18) / 10) * 10);
        const xOf = (t) => pad.l + (t / sim.T) * pw;
        const yOf = (v) => pad.t + ph - (clamp(0, maxY, v) / maxY) * ph;
        ctx.strokeStyle = pal.border;
        ctx.fillStyle = pal.muted;
        ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let i = 0; i <= 4; i++) {
          const v = (maxY / 4) * i;
          const y = yOf(v);
          ctx.beginPath(); ctx.globalAlpha = 0.55; ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + pw, y); ctx.stroke();
          ctx.globalAlpha = 1; ctx.fillText(Math.round(v) + '%', pad.l - 6, y);
        }
        ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        for (let t = 0; t <= 60; t += 10) ctx.fillText(t + 's', xOf(t), pad.t + ph + 5);
        // Filled GC + kswapd overhead area
        ctx.save();
        ctx.fillStyle = pal.c3;
        ctx.globalAlpha = 0.24;
        ctx.beginPath();
        ctx.moveTo(xOf(0), yOf(0));
        tr.forEach((pt) => ctx.lineTo(xOf(pt.t), yOf(pt.tbOverhead)));
        ctx.lineTo(xOf(sim.T), yOf(0));
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = pal.c3;
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        tr.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(xOf(pt.t), yOf(pt.tbOverhead)); else ctx.lineTo(xOf(pt.t), yOf(pt.tbOverhead));
        });
        ctx.stroke();
        ctx.restore();
        if (compare) {
          ctx.save();
          ctx.strokeStyle = pal.c4; ctx.lineWidth = 1.65; ctx.globalAlpha = 0.85; ctx.setLineDash([5, 3]);
          ctx.beginPath();
          tr.forEach((pt, idx) => {
            if (idx === 0) ctx.moveTo(xOf(pt.t), yOf(pt.utCpu)); else ctx.lineTo(xOf(pt.t), yOf(pt.utCpu));
          });
          ctx.stroke();
          ctx.restore();
        }
        ctx.save();
        ctx.strokeStyle = pal.c1; ctx.lineWidth = 2.2;
        ctx.beginPath();
        tr.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(xOf(pt.t), yOf(pt.tbCpu)); else ctx.lineTo(xOf(pt.t), yOf(pt.tbCpu));
        });
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = pal.muted; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText('CPU%', pad.l, 3);
      }
      // Chart C: Memory PSI some & full
      const cPsi = q('[data-gc="canvas-t4-psi"]');
      if (cPsi && cPsi.offsetParent !== null) {
        const { ctx, w, h } = setupCanvas(cPsi);
        ctx.clearRect(0, 0, w, h);
        const pad = { l: 48, r: 14, t: 24, b: 24 };
        const pw = w - pad.l - pad.r;
        const ph = h - pad.t - pad.b;
        const rawMaxPsi = Math.max(5, sim.tbPsiSomeMax, compare ? sim.utPsiSomeMax : 0);
        const maxY = fullPsiScale ? 100 : Math.min(100, Math.ceil((rawMaxPsi * 1.2) / 5) * 5);
        const xOf = (t) => pad.l + (t / sim.T) * pw;
        const yOf = (v) => pad.t + ph - (clamp(0, maxY, v) / maxY) * ph;
        ctx.strokeStyle = pal.border;
        ctx.fillStyle = pal.muted;
        ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let i = 0; i <= 4; i++) {
          const v = (maxY / 4) * i;
          const y = yOf(v);
          ctx.beginPath(); ctx.globalAlpha = 0.55; ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + pw, y); ctx.stroke();
          ctx.globalAlpha = 1; ctx.fillText(Math.round(v) + '%', pad.l - 6, y);
        }
        ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        for (let t = 0; t <= 60; t += 10) ctx.fillText(t + 's', xOf(t), pad.t + ph + 5);
        if (maxY >= 20) {
          ctx.save();
          ctx.strokeStyle = pal.warning; ctx.globalAlpha = 0.75; ctx.setLineDash([4, 4]);
          ctx.beginPath(); ctx.moveTo(pad.l, yOf(20)); ctx.lineTo(pad.l + pw, yOf(20)); ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = pal.warning; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
          ctx.fillText('LMKD partial stall 20%', pad.l + pw - 4, yOf(20) - 2);
          ctx.restore();
        }
        if (maxY >= 70) {
          ctx.save();
          ctx.strokeStyle = pal.error; ctx.globalAlpha = 0.8; ctx.setLineDash([4, 4]);
          ctx.beginPath(); ctx.moveTo(pad.l, yOf(70)); ctx.lineTo(pad.l + pw, yOf(70)); ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = pal.error; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
          ctx.fillText('LMKD complete stall 70%', pad.l + pw - 4, yOf(70) - 2);
          ctx.restore();
        }
        // Fill under TB full avg10
        ctx.save();
        ctx.fillStyle = pal.error;
        ctx.globalAlpha = 0.18;
        ctx.beginPath();
        ctx.moveTo(xOf(0), yOf(0));
        tr.forEach((pt) => ctx.lineTo(xOf(pt.t), yOf(pt.tbFull)));
        ctx.lineTo(xOf(sim.T), yOf(0));
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        if (compare) {
          ctx.save();
          ctx.strokeStyle = pal.c4; ctx.lineWidth = 1.65; ctx.globalAlpha = 0.85; ctx.setLineDash([5, 3]);
          ctx.beginPath();
          tr.forEach((pt, idx) => {
            if (idx === 0) ctx.moveTo(xOf(pt.t), yOf(pt.utSome)); else ctx.lineTo(xOf(pt.t), yOf(pt.utSome));
          });
          ctx.stroke();
          ctx.restore();
        }
        ctx.save();
        ctx.strokeStyle = pal.c1; ctx.lineWidth = 2.2;
        ctx.beginPath();
        tr.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(xOf(pt.t), yOf(pt.tbSome)); else ctx.lineTo(xOf(pt.t), yOf(pt.tbSome));
        });
        ctx.stroke();
        ctx.restore();
        ctx.save();
        ctx.strokeStyle = pal.error; ctx.lineWidth = 1.85;
        ctx.beginPath();
        tr.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(xOf(pt.t), yOf(pt.tbFull)); else ctx.lineTo(xOf(pt.t), yOf(pt.tbFull));
        });
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = pal.muted; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText('PSI%', pad.l, 3);
      }
    }
    function renderS1AndT4() {
      syncControlsFromState();
      const sim = runFullSimulation(state);
      const p = sim.params;
      const leg = sim.legacy;
      q('[data-gc="s1-threshold-badge"]').textContent = 'threshold: ' + sim.threshold.toFixed(1) + ' MiB·s';
      q('[data-gc="s1-legacy-note"]').textContent =
        '舊制換算：minfree=' + leg.minFree + ' / maxfree=' + leg.maxFree + ' MiB × 前景倍率 ' + leg.fgMult + 'x' +
        (p.fg && p.lowram ? '（low_ram=true 已將預設壓回 2x）' : '') +
        ' → target=' + leg.target.toFixed(1) + ' MiB（' + leg.regime + '）。';
      const realAvail = sim.realAvail;
      const effPeak = p.mode === 'steady' ? sim.peakTheo : sim.tbPeakDead;
      const artRamPct = (effPeak / p.mem) * 100;
      const realRamPct = (effPeak / realAvail) * 100;
      const distRatio = p.mem / realAvail;
      q('[data-gc="kpi-tb-count"]').textContent = sim.tbGcCount + ' 次';
      q('[data-gc="kpi-tb-interval"]').textContent = p.mode === 'steady' ? sim.tGcTheo.toFixed(2) + ' s' : sim.firstCycleEndT.toFixed(2) + ' s (首次)';
      q('[data-gc="kpi-tb-peak"]').textContent = sim.tbPeakDead.toFixed(1) + ' MiB';
      q('[data-gc="kpi-tb-ratio"]').textContent = p.mode === 'steady'
        ? (sim.gcCpuS / sim.tGcTheo * 100).toFixed(2) + '% / ' + (Math.min(sim.peakTheo, p.gl - sim.effectiveLive) / sim.effMem * 100).toFixed(2) + '%'
        : sim.cpuPctTb.toFixed(2) + '% / ' + (effPeak / sim.effMem * 100).toFixed(2) + '%';
      const tbBadge = q('[data-gc="kpi-tb-badge"]');
      if (sim.tbCapHits > 0) {
        tbBadge.textContent = '撞上限 ×' + sim.tbCapHits;
        tbBadge.style.color = 'var(--gc-error)';
      } else if (p.mode === 'burst_idle') {
        tbBadge.textContent = '待機自動回收 ✓';
        tbBadge.style.color = 'var(--gc-success)';
      } else {
        tbBadge.textContent = '自動平衡';
        tbBadge.style.color = 'var(--gc-primary)';
      }
      q('[data-gc="kpi-tb-dma"]').innerHTML = p.dma > 0
        ? 'DMA 吃掉 <strong>' + p.dma + ' MiB</strong>：真實可用剩 <strong>' + realAvail + ' MiB</strong>，ART 少算了 <strong>' + distRatio.toFixed(2) + '×</strong>（真實死物件佔比 <strong>' + realRamPct.toFixed(2) + '%</strong> vs 未扣 DMA 的 ' + artRamPct.toFixed(2) + '%）。'
        : '未設定 ION/DMA-BUF 保留區：ART 看到的 MemTotal 等於真實可用 RAM（' + p.mem + ' MiB）。';
      q('[data-gc="kpi-ut-regime"]').textContent = leg.regime;
      q('[data-gc="kpi-ut-count"]').textContent = sim.utGcCount + ' 次';
      q('[data-gc="kpi-ut-interval"]').textContent = sim.utGcCount > 0 ? (sim.T / sim.utGcCount).toFixed(2) + ' s' : '永不觸發';
      q('[data-gc="kpi-ut-peak"]').textContent = leg.delta.toFixed(1) + ' MiB';
      q('[data-gc="kpi-ut-ratio"]').textContent = sim.cpuPctUt.toFixed(2) + '% / ' + sim.utEndDead.toFixed(1) + ' MiB';
      q('[data-gc="kpi-ut-note"]').textContent = p.mode === 'burst_idle'
        ? (sim.utEndDead > 1 ? '停止配置後 heap 停在 target 下方，' + sim.utEndDead.toFixed(1) + ' MiB 死物件一路卡到 60s 都清不掉。' : '剛好收乾淨。')
        : '舊制 delta 固定只看 live heap，配置率 R 暴增時 CPU% 會線性炸開。';
      const ins = q('[data-gc="s1-insight"]');
      if (p.mode === 'burst_idle') {
        const burstArea = (0.5 * p.rate * 4).toFixed(0);
        const utText = sim.utEndDead > 0.5
          ? '新制會自己把待機垃圾清光；舊制只要停在門檻下方，這 <strong>' + sim.utEndDead.toFixed(1) + ' MiB</strong> 死物件會卡到 60 秒都清不掉。'
          : '這組參數下舊制剛好觸發清掉了，但如果爆發量再小一點停在門檻下方，舊制就會卡死清不掉。';
        ins.innerHTML =
          '<div class="gc-causal-box">' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--cause">條件</span><span>前 2 秒短爆發製造了 <strong>' + (p.rate * 2).toFixed(0) + ' MiB</strong> 垃圾，接著 app 停手待機不再配物件。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--mech">過程</span><span>新制先把爆發期累積的 <code class="gc-code">' + burstArea + ' MiB·s</code> 算進面積，停手後改用矩形平推，於 <strong>t = ' + sim.firstCycleEndT.toFixed(2) + ' s</strong> 由 <code class="gc-code">TimebasedGcThresholdCheck</code> 主動叫醒 GC。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--effect">結果</span><span>' + utText + '</span></div>' +
          '</div>';
      } else if (sim.tbCapHits > 0) {
        ins.innerHTML =
          '<div class="gc-causal-box">' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--cause">條件</span><span>配置速率 <strong>R = ' + p.rate.toFixed(1) + ' MiB/s</strong> 產垃圾太快，理論死物件峰值來到 ' + sim.peakTheo.toFixed(1) + ' MiB。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--warn">過程</span><span>堆超過單 app 上限 <code class="gc-code">growth_limit = ' + p.gl + ' MiB</code>，來不及背景回收，被迫觸發 STW 強制暫停（共 <strong>×' + sim.tbCapHits + '</strong> 次）。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--effect">結果</span><span>畫面直接掉幀卡頓。優先拉低 R（少在迴圈裡 new 暫存物件），比硬放大上限有效得多。</span></div>' +
          '</div>';
      } else if (p.dma >= 400 && p.cf === 1.0) {
        ins.innerHTML =
          '<div class="gc-causal-box">' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--cause">條件</span><span>相機／AI 的 DMA 已鎖死 <strong>' + p.dma + ' MiB</strong>，但 ART 還是照靜態 MemTotal=' + p.mem + ' MiB 算分母（失真 <strong>' + distRatio.toFixed(2) + '×</strong>）。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--mech">過程</span><span>ART 誤以為 RAM 還很寬裕，把垃圾堆到 <strong>' + sim.tbPeakDead.toFixed(1) + ' MiB</strong> 才肯出動。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--warn">結果</span><span>剩餘可用 RAM 被雙面夾殺。<strong>試試看：</strong>把 <code class="gc-code">cost_factor</code> 調到 <strong>' + distRatio.toFixed(1) + '×</strong> 左右，峰值會立刻壓回安全區。</span></div>' +
          '</div>';
      } else {
        ins.innerHTML =
          '<div class="gc-causal-box">' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--cause">條件</span><span>穩態以每秒 <strong>' + p.rate.toFixed(1) + ' MiB/s</strong> 產物件，單次 GC 花 ' + p.gccpuMs + ' ms，新制依平方根公式計算門檻。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--mech">過程</span><span>每 <strong>' + sim.tGcTheo.toFixed(2) + ' 秒</strong>收一次、死物件峰值穩在 <strong>' + sim.peakTheo.toFixed(1) + ' MiB</strong>，讓「CPU 耗時比例 ≈ 死物件佔 RAM 比例」自然打平。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--effect">結果</span><span>想同時少掃幾次又少吃 RAM，只要把 R 砍成 1/4，GC 次數跟峰值都會一起減半。</span></div>' +
          '</div>';
      }
      // Tab 4 KPI Strip & Badge
      q('[data-gc="t4-kpi-cpu"]').textContent = sim.tbAvgCpu.toFixed(1) + '% / ' + sim.tbPeakCpu.toFixed(1) + '%';
      q('[data-gc="t4-kpi-cpu-sub"]').textContent = '舊制 ' + sim.utAvgCpu.toFixed(1) + '% / 峰值 ' + sim.utPeakCpu.toFixed(1) + '%（' + p.cores + ' 核）';
      q('[data-gc="t4-kpi-some"]').textContent = sim.tbPsiSomeMax.toFixed(1) + '% / ' + sim.tbPsiSomeEnd.toFixed(1) + '%';
      q('[data-gc="t4-kpi-some-sub"]').textContent = '舊制峰值 ' + sim.utPsiSomeMax.toFixed(1) + '% / 60s 末 ' + sim.utPsiSomeEnd.toFixed(1) + '%';
      q('[data-gc="t4-kpi-full"]').textContent = sim.tbPsiFullMax.toFixed(1) + '% / ' + sim.tbPsiFullEnd.toFixed(1) + '%';
      q('[data-gc="t4-kpi-full-sub"]').textContent = '舊制峰值 ' + sim.utPsiFullMax.toFixed(1) + '% / 60s 末 ' + sim.utPsiFullEnd.toFixed(1) + '%';
      q('[data-gc="t4-kpi-avail"]').textContent = sim.realAvail + ' MiB · STW ×' + sim.tbCapHits;
      let lmkdText = '安全（<20%）';
      let lmkdColor = 'var(--gc-success)';
      if (sim.tbPsiFullMax >= 70 || sim.tbPsiSomeMax >= 70) {
        lmkdText = 'Critical（>=70%）';
        lmkdColor = 'var(--gc-error)';
      } else if (sim.tbPsiSomeMax >= 20) {
        lmkdText = 'Partial Stall（>=20%）';
        lmkdColor = 'var(--gc-warning)';
      }
      const lmkdSub = q('[data-gc="t4-kpi-lmkd"]');
      lmkdSub.textContent = 'LMKD 狀態：' + lmkdText;
      lmkdSub.style.color = lmkdColor;
      const t4Badge = q('[data-gc="t4-lmkd-badge"]');
      t4Badge.textContent = lmkdText;
      t4Badge.style.color = lmkdColor;
      const t4Ins = q('[data-gc="t4-insight"]');
      if (sim.tbPsiFullMax >= 70 || sim.tbPsiSomeMax >= 70) {
        t4Ins.innerHTML =
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--cause">條件</span><span>真可用 RAM 僅 <strong>' + sim.realAvail + ' MiB</strong>，配上 ' + p.cores + ' 核與 R=' + p.rate.toFixed(1) + ' MiB/s，系統幾乎無緩衝空間。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--warn">過程</span><span>PSI 衝破 <strong>70%</strong>（some ' + sim.tbPsiSomeMax.toFixed(1) + '% / full ' + sim.tbPsiFullMax.toFixed(1) + '%），<code class="gc-code">kswapd</code>/ZRAM 跟 GC 聯手塞滿 CPU。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--warn">結果</span><span>整機嚴重停頓，<strong>LMKD 隨時會直接殺掉背景甚至前景 App</strong>。快切「修完＋cost_factor 2.0×」看對比。</span></div>';
      } else if (sim.tbPsiSomeMax >= 20) {
        t4Ins.innerHTML =
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--cause">條件</span><span>在 <code class="gc-code">' + p.cores + '</code> 核與真可用 <strong>' + sim.realAvail + ' MiB</strong> 下，高配置率讓可用記憶體長期貼近低水位。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--warn">過程</span><span>Memory PSI <code class="gc-code">some</code> 衝到 <strong>' + sim.tbPsiSomeMax.toFixed(1) + '%</strong>（越過 LMKD 20% 警戒），回收執行緒與 App 搶 CPU。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--warn">結果</span><span>使用者會感覺捲動掉幀、辨識變慢，LMKD 開始清理背景行程。壓低 R 或拉高 <code class="gc-code">cost_factor</code> 就能降溫。</span></div>';
      } else if (sim.tbCapHits > 0) {
        t4Ins.innerHTML =
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--cause">條件</span><span>總記憶體還夠，但單 app 瞬間頂破上限 <code class="gc-code">growth_limit=' + p.gl + ' MiB</code>（共 ×' + sim.tbCapHits + '）。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--mech">過程</span><span>系統被迫拉起 <code class="gc-code">kGcCauseForAlloc</code> STW 阻塞，在波形圖打出紅色菱形尖刺。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--effect">結果</span><span>平均 CPU 不高，但每次撞牆那一瞬間仍會微卡，減少突發大配置即可消除。</span></div>';
      } else {
        t4Ins.innerHTML =
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--cause">條件</span><span>配置率 <strong>' + p.rate.toFixed(1) + ' MiB/s</strong> 與可用 RAM <strong>' + sim.realAvail + ' MiB</strong> 搭配合理。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--mech">過程</span><span>CPU 峰值 <strong>' + sim.tbPeakCpu.toFixed(1) + '%</strong>，PSI <code class="gc-code">some</code> 最高僅 <strong>' + sim.tbPsiSomeMax.toFixed(2) + '%</strong>，遠低於 LMKD 20% 線。</span></div>' +
          '<div class="gc-causal-row"><span class="gc-causal-tag gc-causal-tag--effect">結果</span><span>畫面流暢無感、不會觸發 ZRAM 抖動或誤殺行程，這就是健康的穩態區間。</span></div>';
      }
      drawSawtooth(sim);
      drawT4Charts(sim);
    }
    // ---------- TAB 2: Multi-Process ROI ----------
    const rEls = {
      mem: q('[data-gc="r-mem"]'),
      aRate: q('[data-gc="r-a-rate"]'),
      dRate: q('[data-gc="r-d-rate"]'),
    };
    function drawRoiChart(sel, seriesList, apps, maxY, T) {
      const canvas = q(sel);
      if (!canvas || canvas.offsetParent === null) return;
      const { ctx, w, h } = setupCanvas(canvas);
      const pal = getPalette();
      ctx.clearRect(0, 0, w, h);
      const pad = { l: 44, r: 10, t: 22, b: 24 };
      const pw = w - pad.l - pad.r;
      const ph = h - pad.t - pad.b;
      const xOf = (t) => pad.l + (t / T) * pw;
      const yOf = (y) => pad.t + ph - (y / maxY) * ph;
      ctx.strokeStyle = pal.border;
      ctx.fillStyle = pal.muted;
      ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const v = (maxY / 4) * i;
        const y = yOf(v);
        ctx.beginPath(); ctx.globalAlpha = 0.5; ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + pw, y); ctx.stroke();
        ctx.globalAlpha = 1; ctx.fillText(String(Math.round(v)), pad.l - 5, y);
      }
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      for (let t = 0; t <= 60; t += 15) ctx.fillText(t + 's', xOf(t), pad.t + ph + 5);
      ctx.fillStyle = pal.muted; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText('MiB', pad.l, 3);
      seriesList.forEach((arr, idx) => {
        ctx.save();
        ctx.strokeStyle = pal[apps[idx].colorKey];
        ctx.lineWidth = idx === 0 || idx === 3 ? 2.1 : 1.45;
        ctx.globalAlpha = idx === 0 || idx === 3 ? 1 : 0.72;
        if (idx === 3) ctx.setLineDash([5, 3]);
        ctx.beginPath();
        arr.forEach((pt, i) => {
          if (i === 0) ctx.moveTo(xOf(pt.t), yOf(pt.y)); else ctx.lineTo(xOf(pt.t), yOf(pt.y));
        });
        ctx.stroke();
        ctx.restore();
      });
    }
    function simMultiProcess() {
      const mem = Number(rEls.mem.value);
      const aRate = Number(rEls.aRate.value);
      const dRate = Number(rEls.dRate.value);
      syncSlider(rEls.mem); syncSlider(rEls.aRate); syncSlider(rEls.dRate);
      q('[data-gc="rv-mem"]').textContent = mem + ' MiB';
      q('[data-gc="rv-a-rate"]').textContent = aRate + ' MiB/s';
      q('[data-gc="rv-d-rate"]').textContent = dRate.toFixed(1) + ' MiB/s';
      const apps = [
        { name: 'App A', live: 16, rate: aRate, colorKey: 'c1', cssVar: '--gc-c1', gcCpu: 0.08 },
        { name: 'App B', live: 16, rate: 2.0, colorKey: 'c3', cssVar: '--gc-c3', gcCpu: 0.08 },
        { name: 'App C', live: 96, rate: 24.0, colorKey: 'c5', cssVar: '--gc-c5', gcCpu: 0.14 },
        { name: 'App D', live: 96, rate: dRate, colorKey: 'c4', cssVar: '--gc-c4', gcCpu: 0.14 },
      ];
      const T = 60.0, dt = 0.1, steps = Math.round(T / dt);
      const utSeries = apps.map(() => []);
      const tbSeries = apps.map(() => []);
      const stats = apps.map((a) => ({ name: a.name, live: a.live, rate: a.rate, utGc: 0, tbGc: 0, utSum: 0, tbSum: 0 }));
      let utCpuTotal = 0, tbCpuTotal = 0;
      apps.forEach((a, idx) => {
        const utDelta = Math.min(32, Math.max(8, a.live));
        const tbThresh = 0.5 * a.gcCpu * mem;
        let ud = 0, td = 0, tp = 0;
        for (let i = 0; i <= steps; i++) {
          const t = i * dt;
          utSeries[idx].push({ t, y: ud });
          tbSeries[idx].push({ t, y: td });
          stats[idx].utSum += ud;
          stats[idx].tbSum += td;
          if (i === steps) break;
          ud += a.rate * dt;
          const prevTd = td;
          td += a.rate * dt;
          tp += 0.5 * (prevTd + td) * dt;
          if (ud >= utDelta) { stats[idx].utGc++; utCpuTotal += a.gcCpu; utSeries[idx].push({ t: t + dt, y: ud }); ud = 0; }
          if (tp >= tbThresh) { stats[idx].tbGc++; tbCpuTotal += a.gcCpu; tbSeries[idx].push({ t: t + dt, y: td }); td = 0; tp = 0; }
        }
        stats[idx].utAvg = stats[idx].utSum / (steps + 1);
        stats[idx].tbAvg = stats[idx].tbSum / (steps + 1);
      });
      const utTotalMem = stats.reduce((s, x) => s + x.utAvg, 0);
      const tbTotalMem = stats.reduce((s, x) => s + x.tbAvg, 0);
      const utCores = utCpuTotal / T, tbCores = tbCpuTotal / T;
      q('[data-gc="roi-ut-mem"]').textContent = '死物件 ' + utTotalMem.toFixed(1) + ' MiB';
      q('[data-gc="roi-ut-cpu"]').textContent = 'CPU ' + utCores.toFixed(4) + ' cores';
      q('[data-gc="roi-tb-mem"]').textContent = '死物件 ' + tbTotalMem.toFixed(1) + ' MiB';
      q('[data-gc="roi-tb-cpu"]').textContent = 'CPU ' + tbCores.toFixed(4) + ' cores';
      const memDiffPct = ((utTotalMem - tbTotalMem) / Math.max(1, utTotalMem)) * 100;
      const cpuDiffPct = ((utCores - tbCores) / Math.max(0.0001, utCores)) * 100;
      const memWord = memDiffPct >= 0 ? '省 ' + memDiffPct.toFixed(1) + '%' : '多 ' + (-memDiffPct).toFixed(1) + '%';
      const cpuWord = cpuDiffPct >= 0 ? '省 ' + cpuDiffPct.toFixed(1) + '%' : '多 ' + (-cpuDiffPct).toFixed(1) + '%';
      let roiExplain = '';
      if (memDiffPct >= 0 && cpuDiffPct >= 0) {
        roiExplain = '這組參數下新制把回收次數挪離低 ROI 小行程，同時壓低總死物件與 GC CPU（雙贏）。';
      } else if (memDiffPct < 0 && cpuDiffPct >= 0) {
        roiExplain = 'MemTotal=' + mem + ' MiB 夠寬裕，新制選擇用更多閒置 RAM 換回大幅降低的 GC CPU；往左拉低 MemTotal 會立刻看到新制收緊、拉回記憶體。';
      } else if (memDiffPct >= 0 && cpuDiffPct < 0) {
        roiExplain = '記憶體比較吃緊，新制寧願多花一點 GC CPU 提早回收，把平均死物件壓下來避免爆 RAM。';
      } else {
        roiExplain = '這組極端配置率下兩邊都被逼到高壓區，可先降低 App A 配置率再比較平方根重平衡效果。';
      }
      q('[data-gc="roi-summary"]').innerHTML =
        '總體比較（新制 vs 舊制）：未回收記憶體 <strong style="color:' + (memDiffPct >= 0 ? 'var(--gc-success)' : 'var(--gc-warning)') + '">' + memWord + '</strong>' +
        '（' + utTotalMem.toFixed(1) + ' → ' + tbTotalMem.toFixed(1) + ' MiB）｜GC CPU <strong style="color:' + (cpuDiffPct >= 0 ? 'var(--gc-success)' : 'var(--gc-warning)') + '">' + cpuWord + '</strong>' +
        '（' + utCores.toFixed(4) + ' → ' + tbCores.toFixed(4) + ' cores）' +
        '<div class="gc-note" style="margin-top:0.35rem;"><strong>解讀：</strong>' + roiExplain + '</div>';
      q('[data-gc="roi-table-body"]').innerHTML = stats.map((st, idx) =>
        '<tr><td style="font-weight:700;color:var(' + apps[idx].cssVar + ')">' + st.name + '</td>' +
        '<td style="color:var(--gc-muted)">' + st.live + ' MiB / ' + st.rate + ' MiB/s</td>' +
        '<td>' + st.utGc + ' 次</td><td style="font-weight:700;">' + st.tbGc + ' 次</td>' +
        '<td>' + st.utAvg.toFixed(1) + ' MiB</td><td style="font-weight:700;">' + st.tbAvg.toFixed(1) + ' MiB</td></tr>'
      ).join('');
      let maxY = 40;
      [...utSeries, ...tbSeries].forEach((arr) => arr.forEach((pt) => { if (pt.y > maxY) maxY = pt.y; }));
      maxY *= 1.1;
      drawRoiChart('[data-gc="canvas-roi-ut"]', utSeries, apps, maxY, T);
      drawRoiChart('[data-gc="canvas-roi-tb"]', tbSeries, apps, maxY, T);
    }
    Object.values(rEls).forEach((el) => el.addEventListener('input', simMultiProcess));
    q('[data-gc="btn-roi-reset"]').addEventListener('click', () => {
      rEls.mem.value = '6144'; rEls.aRate.value = '28'; rEls.dRate.value = '1.5';
      simMultiProcess();
    });
    // ---------- TAB 3A: Generational Crossover ----------
    const gEls = {
      ty: q('[data-gc="g-ty"]'),
      tf: q('[data-gc="g-tf"]'),
      prior: q('[data-gc="g-prior"]'),
    };
    function renderGen() {
      let tyMs = Number(gEls.ty.value);
      let tfMs = Number(gEls.tf.value);
      if (tfMs <= tyMs + 10) { tfMs = tyMs + 10; gEls.tf.value = String(tfMs); }
      const prior = Number(gEls.prior.value);
      Object.values(gEls).forEach(syncSlider);
      q('[data-gc="gv-ty"]').textContent = tyMs + ' ms';
      q('[data-gc="gv-tf"]').textContent = tfMs + ' ms';
      q('[data-gc="gv-prior"]').textContent = prior + ' MiB';
      const ty = tyMs / 1000, tf = tfMs / 1000;
      const bCross = prior * (ty / (tf - ty));
      q('[data-gc="g-cross-readout"]').textContent = '交叉點 B_cross = ' + bCross.toFixed(1) + ' MiB';
      q('[data-gc="g-cross-desc"]').textContent =
        '白話說：垃圾不多（< ' + bCross.toFixed(1) + ' MiB）時，一次大掃（Full）把舊帳全清比較划算；一旦新垃圾堆超過 ' + bCross.toFixed(1) + ' MiB，小掃（Young）每毫秒清得更多，所以 ART 寧願多等一下改跑小掃。';
      const canvas = q('[data-gc="canvas-gen"]');
      if (!canvas || canvas.offsetParent === null) return;
      const { ctx, w, h } = setupCanvas(canvas);
      const pal = getPalette();
      ctx.clearRect(0, 0, w, h);
      const maxX = Math.max(60, Math.ceil((bCross * 2.1) / 10) * 10);
      const tpYoungAt = (b) => b / ty;
      const tpFullAt = (b) => (prior + b) / tf;
      const maxY = Math.max(tpYoungAt(maxX), tpFullAt(maxX)) * 1.1;
      const pad = { l: 50, r: 14, t: 24, b: 28 };
      const pw = w - pad.l - pad.r;
      const ph = h - pad.t - pad.b;
      const xOf = (b) => pad.l + (b / maxX) * pw;
      const yOf = (y) => pad.t + ph - (y / maxY) * ph;
      const cx = xOf(bCross);
      ctx.save();
      ctx.fillStyle = pal.c4; ctx.globalAlpha = 0.08;
      ctx.fillRect(pad.l, pad.t, Math.max(0, cx - pad.l), ph);
      ctx.fillStyle = pal.c1;
      ctx.fillRect(cx, pad.t, Math.max(0, pad.l + pw - cx), ph);
      ctx.restore();
      ctx.strokeStyle = pal.border;
      ctx.fillStyle = pal.muted;
      ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const v = (maxY / 4) * i;
        const y = yOf(v);
        ctx.beginPath(); ctx.globalAlpha = 0.5; ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + pw, y); ctx.stroke();
        ctx.globalAlpha = 1; ctx.fillText(String(Math.round(v)), pad.l - 6, y);
      }
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      const stepX = Math.max(10, Math.round(maxX / 5 / 10) * 10);
      for (let b = 0; b <= maxX; b += stepX) ctx.fillText(String(b), xOf(b), pad.t + ph + 6);
      ctx.save();
      ctx.strokeStyle = pal.c1; ctx.lineWidth = 2.3;
      ctx.beginPath(); ctx.moveTo(xOf(0), yOf(tpYoungAt(0))); ctx.lineTo(xOf(maxX), yOf(tpYoungAt(maxX))); ctx.stroke();
      ctx.strokeStyle = pal.c4; ctx.lineWidth = 2.1; ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.moveTo(xOf(0), yOf(tpFullAt(0))); ctx.lineTo(xOf(maxX), yOf(tpFullAt(maxX))); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = pal.muted; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(cx, pad.t); ctx.lineTo(cx, pad.t + ph); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = pal.primary;
      ctx.beginPath(); ctx.arc(cx, yOf(tpYoungAt(bCross)), 5, 0, Math.PI * 2); ctx.fill();
      ctx.font = '11.5px sans-serif';
      ctx.fillStyle = pal.c4; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      if (cx - pad.l > 64) ctx.fillText('偏好 Full', pad.l + 8, pad.t + 6);
      ctx.fillStyle = pal.c1; ctx.textAlign = 'right';
      if (pad.l + pw - cx > 76) ctx.fillText('偏好 Young', pad.l + pw - 8, pad.t + 6);
      ctx.fillStyle = pal.muted; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText('MiB/s', pad.l, 3);
      ctx.restore();
    }
    Object.values(gEls).forEach((el) => el.addEventListener('input', renderGen));
    // ---------- TAB 3B: Native Blind Spot Probe ----------
    const N_THRESH = 41.0;
    const N_LMKD_LIMIT = 512;
    const nState = { t: 0, mBytes: 0, mProg: 0, nrBytes: 0, nrProg: 0, nuBytes: 0, killed: false, log: [] };
    function pushLog(msg) {
      nState.log.unshift('[t=' + nState.t.toFixed(1) + 's] ' + msg);
      if (nState.log.length > 6) nState.log.pop();
    }
    function renderNative() {
      q('[data-gc="n-clock"]').textContent = 't = ' + nState.t.toFixed(1) + ' s';
      q('[data-gc="nv-m-val"]').textContent = nState.mProg.toFixed(1) + ' / ' + N_THRESH.toFixed(1);
      q('[data-gc="nb-m"]').style.width = Math.min(100, (nState.mProg / N_THRESH) * 100) + '%';
      q('[data-gc="nv-m-bytes"]').textContent = '死物件：' + nState.mBytes + ' MiB（純時間與 Java 檢查）';
      q('[data-gc="nv-nr-val"]').textContent = nState.nrProg.toFixed(1) + ' / ' + N_THRESH.toFixed(1);
      q('[data-gc="nb-nr"]').style.width = Math.min(100, (nState.nrProg / N_THRESH) * 100) + '%';
      q('[data-gc="nv-nr-bytes"]').textContent = 'Native：' + nState.nrBytes + ' MiB（僅通知時加總）';
      q('[data-gc="nv-nu-val"]').textContent = nState.nuBytes + ' / ' + N_LMKD_LIMIT + ' MiB';
      q('[data-gc="nb-nu"]').style.width = Math.min(100, (nState.nuBytes / N_LMKD_LIMIT) * 100) + '%';
      q('[data-gc="nv-nu-bytes"]').textContent = nState.killed ? '[KILL] 超過 512 MiB：已遭 LMKD kill' : 'ART 感知值：永遠 0 MiB';
      q('[data-gc="n-log"]').innerHTML = nState.log.map((l) => '<li>' + l + '</li>').join('');
    }
    function resetNative() {
      nState.t = 0; nState.mBytes = 0; nState.mProg = 0; nState.nrBytes = 0; nState.nrProg = 0; nState.nuBytes = 0;
      nState.killed = false; nState.log = [];
      pushLog('就緒。試著先加未註冊 mmap/ION 再連續推進時間，觀察 ART 反應。');
      renderNative();
    }
    q('[data-gc="btn-n-java"]').addEventListener('click', () => {
      if (nState.killed) return;
      nState.mBytes += 16;
      if (nState.mProg >= N_THRESH) {
        pushLog('Java 配置觸發：Managed 達標 → 執行 GC，僅清 Java；已註冊 Native 仍未被一起計入。');
        nState.mBytes = 0; nState.mProg = 0;
      } else {
        pushLog('+16 MiB Java（僅檢查 Managed=' + nState.mProg.toFixed(1) + '，忽略 Native 進度 ' + nState.nrProg.toFixed(1) + '）');
      }
      renderNative();
    });
    q('[data-gc="btn-n-reg"]').addEventListener('click', () => {
      if (nState.killed) return;
      nState.nrBytes += 16;
      const sum = nState.mProg + nState.nrProg;
      if (sum >= N_THRESH) {
        pushLog('kGcCauseForNativeAlloc 觸發！Managed(' + nState.mProg.toFixed(1) + ') + Native(' + nState.nrProg.toFixed(1) + ') = ' + sum.toFixed(1) + ' ≥ ' + N_THRESH + ' → 執行回收。');
        nState.mBytes = 0; nState.mProg = 0; nState.nrBytes = 0; nState.nrProg = 0;
      } else {
        pushLog('+16 MiB 已註冊 Native 通知（雙進度加總=' + sum.toFixed(1) + ' / ' + N_THRESH.toFixed(1) + '，尚未達標）。');
      }
      renderNative();
    });
    q('[data-gc="btn-n-unreg"]').addEventListener('click', () => {
      if (nState.killed) return;
      nState.nuBytes += 64;
      if (nState.nuBytes >= N_LMKD_LIMIT) {
        nState.killed = true;
        pushLog('[LMKD KILL] 未註冊 mmap/ION 達到 512 MiB，行程直接被殺，ART 全程沒觸發過 GC。');
      } else {
        pushLog('+64 MiB 未註冊 C++ mmap/ION（共 ' + nState.nuBytes + ' MiB）。ART 無通知，進度維持不變。');
      }
      renderNative();
    });
    q('[data-gc="btn-n-time"]').addEventListener('click', () => {
      if (nState.killed) return;
      nState.t += 1.0;
      nState.mProg += nState.mBytes;
      nState.nrProg += nState.nrBytes;
      if (nState.mProg >= N_THRESH) {
        pushLog('純時間觸發：Managed 面積達 ' + nState.mProg.toFixed(1) + ' ≥ ' + N_THRESH + ' → 喚醒回收並清掉 Java 物件。');
        nState.mBytes = 0; nState.mProg = 0;
      } else if (nState.nrBytes > 0 || nState.nuBytes > 0) {
        pushLog('推進 +1.0s（純待機）：Managed=' + nState.mProg.toFixed(1) + ' 未達標 → ART 不會掃描 Native(' + nState.nrBytes + ' MiB) 或 ION(' + nState.nuBytes + ' MiB)！');
      } else {
        pushLog('推進 +1.0s：目前全空閒，無 GC 動作。');
      }
      renderNative();
    });
    q('[data-gc="btn-n-reset"]').addEventListener('click', resetNative);
    function renderAll() {
      renderS1AndT4();
      simMultiProcess();
      renderGen();
      renderNative();
    }
    root.__boochGcSim = { renderAll, runFullSimulation, getState: () => ({ ...state }) };
    window.addEventListener('themechange', () => requestAnimationFrame(renderAll));
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => requestAnimationFrame(renderAll));
      ro.observe(root);
    }
    if (typeof MutationObserver !== 'undefined') {
      const mo = new MutationObserver(() => requestAnimationFrame(renderAll));
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-gc-theme'] });
      if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
      mo.observe(root, { attributes: true, attributeFilter: ['data-gc-theme'] });
    }
    resetNative();
    renderAll();
  }
  function bootAll() {
    document.querySelectorAll('.booch-gc-sim').forEach(initSimulator);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootAll);
  } else {
    bootAll();
  }
})();
</script>
</div>
<!-- booch-gc-sim:end -->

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
