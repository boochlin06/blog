# Android 爛裝置想跑人臉辨識 番外二 – Time-based GC 廢掉四顆舊參數之後，2GB 門禁機要怎麼重調才更耐操

> 原文網址：https://boochlin.com/?p=1770
> 發布日期：2026-12-29
> 文章編號：1770

![FOUR KNOBS DEAD. TWO RULES LEFT.](../../assets/images/godfather_timebased_gc_2gb_cover.webp)

> **Android 18 Time-based GC 三部曲**：[上篇（原理與 AOSP 17 r2 原始碼）](https://boochlin.com/?p=1736)｜[中篇（App／JNI 遷移排雷）](https://boochlin.com/?p=1743)｜下篇（2GB 爛裝置系統重調）

前面寫過 Android 18 的 time-based GC 怎麼算，也把舊的 2GB 門禁機專案翻出來修了一輪 `finalize()` 跟高頻配置。

寫完總覺得哪裡沒講透。

這台機器從第 0 篇到現在，核心原則從來不是跑分好看，是在一顆 2019 年的四核 1.3GHz A53、實體只有 `1,909,104 KB`（約 `1,864.4 MiB`）ram 的板子上活下來。以前我在第 5 篇好不容易摸出一組 `dalvik.vm.heap*` 參數，現在底層規則一改，舊帳本到底還剩多少能用？

這篇不重講基礎定義。

也不重複抓 code bug。

我直接拿這系列過去的實測基線，代入 Android 17／18 官方新公式重算一遍，看看哪些地方會變爽、哪些工控盲區反而會把機器搞掛，最後順便整理一套還沒升上新版的 Android 10～15 舊板子能直接偷學的做法。

(先講清楚，這篇的 Android 17／18 數據都是拿本系列實測基線代入官方公式推演，不是實機跑分；等哪天工控板真有 Android 18 BSP 上桌，最後那段 Perfetto 驗收表才算數。)

![Android 17/18 Time-based GC — 2GB Edge Device Playbook](../../assets/images/timebased_gc_2gb_edge_diagram.webp)

## 先翻第 5 篇的舊帳：6 顆旋鈕死 4 顆，而且那個 0.7 其實沒管多少

我在第 5 篇替這台 2GB 門禁機留下的設定是這樣：

```ini
dalvik.vm.heapgrowthlimit=160m
dalvik.vm.heapsize=256m
dalvik.vm.heapstartsize=8m
dalvik.vm.heapminfree=8m
dalvik.vm.heapmaxfree=16m
dalvik.vm.heaptargetutilization=0.7
```

到第 6 篇為了壓得更死，我還把 `heapgrowthlimit` 進一步收成 `128m`。

切到 time-based GC 之後，上面那六行直接死掉四行。

`heaptargetutilization`、`heapminfree`、`heapmaxfree` 全部退場，只剩 `heapgrowthlimit` 跟 `heapsize` 兩條硬護欄還活著（`heapstartsize` 照官方 Android 18 目標也不再需要特例，不過截至 AOSP 17 `r2` 首次 GC 完成前仍會先跑一次 `heapstartsize` 排程，收完第一輪才正式切換）。

其實回頭用舊制公式驗算一下，我也沒什麼好捨不得的。

舊制先算 `delta = live × (1 / 0.7 - 1)` 並夾在 `[8m, 16m]` 之間，算出 `0.7` 其實只在 live heap 介於 `18.7 MiB` 到 `37.3 MiB` 時才真有槓桿，跟後面乘幾倍無關。

至於前景倍數有兩個版本：一般非 `low_ram` 機子預設是 `1 + 2 = 3` 倍，穩態 `15 MiB` 會放行到 `24 MiB` 緩衝（heap 衝 `39 MiB`），撞到 `16m` 上限更放到 `48 MiB`。

但這台機在第 2、4 篇開了 `ro.config.low_ram=true`。

AOSP `runtime.cc` 的 `is_low_memory_mode_` 沒另設倍率時會強壓回 `1.0f`，不會乘 3 倍。而且 ART 永遠先跑 `GrowForUtilization()` 再呼叫 `LogGC()`，log 的 `A/B` 代表回收後存活 `A` 跟更新後門檻 `B`；所以第 5 篇調參前那行 `67MB/75MB`（`+8MB`），就是原廠 2GB 預設 `heapmaxfree=8m` 乘 `1.0f` 的結果，就算後來拉到 `16m` 也只到 `67MB/83MB`，遠低於 3 倍機子的 `115MB`。

說穿了，我以前調的那顆 `0.7` 大半輩子根本沒上班。

## 把系列實測基線塞進官方公式，算給自己看

新制門檻面積固定等於 `0.5 × cpu_cost × M`。穩態配置速率 `R` 下走三角形面積，回收間隔 `Δt = √(cpu_cost × M / R)`、容忍垃圾量 `ΔB = √(cpu_cost × M × R)`；但若短爆發（`t_burst ≪ t_idle`）配完 `B` 大小就停手待機，面積改按矩形 `B × t_idle` 平推累積，沒有那個 `0.5` 係數，因此 `t_idle = threshold / B`（若爆發期較長，分子還得先扣掉爆發階段預先累積的面積）。

底下拿系列數字代進去。`M` 用 ART 看得到的整機總量 `1,864.4 MiB`；Full／CC GC 先借第 5 篇 log 的 `400ms`（AOSP 17 `r2` 實作 `CLOCK_THREAD_CPUTIME_ID` 只量單一 GC 執行緒 CPU 時間，物理上恆小於等於 wall-clock，加上 `HeapTaskDaemon` 跑在 `nice +4` 易被搶占通常還更短；這裡先當保守上界代理，實機得看 Perfetto）；Young GC 舊機沒實測過，先抓 `40ms`（`0.04s`）對照。

以下「回收 `ΔB`」與「`Δt`」皆為官方公式推演值：

| 情境（實測來源） | 配置率 `R` | Full GC (`400ms`) `ΔB` / `Δt` | Young GC (`40ms`) `ΔB` / `Δt` |
| --- | ---: | ---: | ---: |
| 鐵碗極穩態 | `0.1 MiB/s` | `8.6 MiB` / `86.4s` | `2.7 MiB` / `27.3s` |
| 一般 UI 輕負載 | `1.0 MiB/s` | `27.3 MiB` / `27.3s` | `8.6 MiB` / `8.6s` |
| 中等配置抖動 | `10.0 MiB/s` | `86.4 MiB` / `8.6s` | `27.3 MiB` / `2.7s` |
| 舊 ToF 回呼炸裂（`#1743`） | `61.5 MiB/s` | `214.2 MiB` / `3.5s` | `67.7 MiB` / `1.1s` |
| 未池化雙鏡拷貝（`#912` 近似） | `90.0 MiB/s` | `259.1 MiB` / `2.9s` | `81.9 MiB` / `0.9s` |

(註：`#912` 原始雙鏡串流是 `69.1 MB/s`，未池化拷貝約 `92.16 MB/s` 即 `87.9 MiB/s`，表內取 `90.0 MiB/s` 作代理計算。)

看這張表馬上懂一件事。

如果 code 還是每幀狂 new `61.5 MiB/s` 到 `90 MiB/s`，弱 A53 上單次 Full GC 要吃 `400ms`，ART 為了省 cpu 反而會一路把垃圾門檻推到 `214 MiB`～`259 MiB`。

直接撞上 `128m`／`160m` 的 `heapgrowthlimit` 硬牆（雖說 AOSP 17 `r2` 已有 `ProactiveGcRequested` 跟 `concurrent_start_bytes_` 提前拉併發 GC，但在弱 A53 狂配下還是很容易被超車），先阻塞跑 STW `kGcCauseForAlloc`，清完後 live heap 還塞不下上限才會真的 OOM。

要是 manifest 還掛著 `android:largeHeap="true"`（`256m`），它就真的敢一路吃掉扣除釘死空間後超過三成（`256 / 800 = 32%`）的可周轉 ram，順手把整台機器送給 LMKD。

反過來說，只要守住鐵碗 `0.1`～`1.0 MiB/s`，Young GC 只要 `2.7`～`8.6 MiB` 就會順順收掉，貼近甚至緊於舊制 `low_ram` 1 倍緩衝（`8 MiB`），更遠瘦於一般 3 倍機子的 `24 MiB`。

## 工控板實際踩到的兩個盲區：分母算錯跟 Native 不計時

搬到這種雙鏡門禁機上，算式有兩個地方跟手機很不一樣。

第一個是分母沒扣掉釘死的記憶體。

我在第 3 篇提過相機 ION／DMA-BUF 是 kernel 釘死的 Non-LRU 頁面，加上核心跟 AI 權重，這篇拿一個工控常見水位來推演：假設合計鎖死大約 `1,064 MiB`，實際能讓系統跟 app 彈性周轉的空間只剩約 `800 MiB`。

偏偏 ART 公式看的 `total_device_memory` 沒把這層算進去。

Android 底層從 `MemTotal`（`sysinfo`／`sysconf(_SC_PHYS_PAGES)`）取總量時，只扣掉 Bootloader 跟 Modem 等開機靜態保留區（`1,909,104 KB` = `1,864.4 MiB`），完全不管執行期被 ION／DMA-BUF 釘死的頁面跟模型佔用。

拿 `1,864.4 / 800` 算一下，門檻面積直接被高估 **`2.33 倍`**（Full GC 從 `160.0` 膨脹到 `372.9 MiB·s`）。套進平方根之後，容忍的未回收記憶體被放大 **`1.53 倍`**，待機時間也慢了 **`2.33 倍`**。

ART 以為你在開 2GB 小轎車，其實後車廂早就鎖死一噸的相機跟模型了。

還沒改 ART 原始碼之前，我會直接把僅存的兩條硬護欄收緊：拔掉 `android:largeHeap="true"`，把 `dalvik.vm.heapgrowthlimit` 壓回 `96m`～`128m`，`dalvik.vm.heapsize` 壓在 `128m`～`160m`。我寧可讓有 bug 的程序早點撞牆曝屍，也不要它默默把整機頁快取吃乾。

第二個是 native 門檻通知的盲區。

ART 其實維護兩條時間積分進度（Java 與 Native 各自的 `threshold progress`）；其中 Native 位元組總量來自 `mallinfo().uordblks` 加 `native_bytes_registered_`（`NativeAllocationRegistry.createMalloced` 走 `mallinfo` 不重複寫入註冊量）。而且**只有在收到 native 通知時**才會把兩條進度加起來檢查；純時間流逝、一般 Java 配置，或 C++ 繞過 `malloc` 走 `mmap`／ION 沒註冊的緩衝區，永遠不會叫起 native GC。

翻譯成門禁機現場就是：最後一個員工刷完臉走掉，某個 Java wrapper 身上還掛著沒註冊或沒釋放的 C++／ION buffer，就算門口待機十小時，pure time triggering 也不會幫你把這塊 native 垃圾踢出去。

(老實說這點蠻容易漏掉的。)

第 6 篇的 0-new 鐵碗池跟顯式 `close()`，在新制底下反而更不能偷懶。

## ZRAM、LMKD 跟那 90% 的待機時間

講完壞消息，這個機制對 2GB 門禁機還是有一個超補的紅利。

我在第 3 篇跟第 4 篇一直很頭痛一件事：系統常駐服務跟背景小工具在舊制底下，只要配置完沒撞到 `target_footprint`，那堆死物件就永遠卡在記憶體裡；`kswapd` 看到壓力上來，還得花弱 A53 的 cpu 把這些垃圾壓進 `256MB LZ4 ZRAM`，等到哪天再解壓回來，白白拉高 PSI stall 去引爆 LMKD。

現在換成 time-based triggering，純時間門檻會自己往下掉。

用官方公式推演，Young GC（`40ms`，`threshold = 37.3 MiB·s`）下，背景或待機殘留 `4 MiB` 垃圾大概 **`9.3 秒`** 就會自動被收掉；殘留 `10 MiB` 只要 **`3.7 秒`**（就算升級成 Full GC，也是 **`37.3 秒`** 內掃乾淨）。這等於把原本要丟進 ZRAM 壓縮的死資料，在進 ZRAM 之前就提前清空了。

所以 kernel 參數不用再越壓越緊。

ZRAM 維持第 3 篇設好的 `256MB LZ4`、`page-cluster=0` 與 `swappiness=60`（視負載往 `40`～`60` 微調即可）。LMKD 這邊要注意一個版本斷層：Android 11～18 啟用 PSI 新策略（`use_new_strategy=true`，且 cgroup v2 `memory` 下舊策略直接不啟用）後，第 4 篇的 `ro.lmk.low=900` 跟 `ro.lmk.medium=500` **其實已經不再生效**；實際繼續守線的是 `ro.lmk.kill_heaviest_task=true` 跟 PSI 新參數（`psi_partial_stall_ms=200`／`psi_complete_stall_ms=700` 本來就是 `low_ram` 預設，另外像 `thrashing_limit`、`swap_free_low_percentage`、`lowmem_min_oom_score`）。

少一次無謂換頁，弱 A53 就多一分喘息。

## 怎麼反過來利用它：280ms 刷臉窗、Native Young GC 與 AOSP 魔改

看懂門檻曲線之後，其實可以把新制拿來替自己打工。

第一個是速度。第 9.1 篇把端到端辨識壓到 **`280ms`**，如果進辨識前剛收過一輪，這 `0.28 秒` 就算暫配 `4 MiB`，新增面積也才 `0.5 × 0.28 × 4 = 0.56 MiB·s`，連 Young GC 門檻 `37.3 MiB·s` 的六十分之一都不到，幾乎 **0 GC 停頓** 跑完。

但邊界就在這。

要是門口之前早留著 `4 MiB` 殘留發呆了 `8.5～9.2 秒`（累積 `34～36.8 MiB·s`），這時有人靠過來刷臉再多配出 `4 MiB`，這 `0.28 秒` 新增的 `~1.68 MiB·s`（既有矩形加新三角）就會逼近甚至在辨識正中央跨過 `37.3 MiB·s` 門檻。

所以才要同時靠 3 槽鐵碗把待機跟辨識配置壓近於 0，並靠下一條守住數十 ms 的 Young GC 退路，才不會被 `400ms` Full GC 撞翻。

第二個是第 5 篇最痛的 `NativeAlloc concurrent copying GC`，當時一條 log 就吃掉 `396ms`。

新制讓 native allocation 也能跑 Young GC，不用每次全盤重掃。ART 挑選 Young 還是 Full 比的是預期吞吐量（`bytes_reclaimed / time_taken`）：Full 完第一次預設跑 Young，之後只要新配置累積夠多可回收垃圾、讓 Young 吞吐反超 Full，ART 甚至會故意等過 Full 門檻也要換更快的 Young；直到 Young 壓不住 heap 成長才退回 Full。App 層要做的就是把 5,000 人特徵索引等常駐資料穩穩放進老年代，別讓短命影像 wrapper 漏進靜態欄位拉低 Young 回收率。

第三個如果真有全封閉 AOSP 改碼權限，我會考慮動兩個地方，但都得先踩穩現實邊界。

一是處理那 `2.33 倍` 分母失真。自 Android 12 起 ART 已包進 Project Mainline APEX（`com.android.art`），改 C++ 扣掉 ION／DMA-BUF 只要接 GMS 更新就會被蓋掉。有趣的是 AOSP 17 `r2`（`AndroidRuntime.cpp` → `time_based_gc_trigger.cc`）其實留了一顆 `double` 內部屬性 `dalvik.vm.heap-memory-gc-cost-factor`（公式 `total_memory_kb / (2.0 * factor)`），設成 `2.33` 免改 C++ 就等價把分母縮回 `800 MiB`；但它是非公開屬性，不保證 Android 18 還留著，封閉 ROM 還是得靠 `heapgrowthlimit`/`heapsize` 硬護欄保底。

二是配合第 9.1 篇的 4 核綁核（Core 0 給 UI／系統、Core 1 RGB、Core 2 ToF、Core 3 AI），把 `HeapTaskDaemon`（`nice +4`）關進 Core 0。先講清楚：現代 CC 跟 CMC 回收器根本不用舊式 `Heap thread pool`（AOSP 17 `r2` 已拔掉建池，舊版池大小也是取 `max` 非相加），併發協助都落在 mutator 執行緒上（CC read-barrier／CMC userfaultfd）。真正要注意的是兩件事：

Android `libprocessgroup` 在生命週期切換會重置 `cpuset`，而且 cgroup v2 得掛 `threaded`／`cgroup.threads` 才能做執行緒級綁定（原生預設 `cpuset` 常仍掛在 v1）。

更別把 Core 0 擠到餓死，否則不只拉長 GC 耗時，回收追不上配置還會逼 mutator 一直踩 barrier slow path 甚至撞出 STW `kGcCauseForAlloc`。

順帶一提，很多人看到 Marisa Kirisame 那組跨行程平方根 ROI，會手癢想把 `facegate` 拆成 UI 跟推論兩個行程。

在 2GB 板子上我勸你別拆。

從第 2 篇實測拔掉 `Launcher3`（`45 MB`）跟 `LatinIME`（`30 MB`）就知道，每多開一個獨立 Android 行程都得先扛數十 MB 的 ART／Zygote 與 Binder 基礎開銷；況且把配置率 `R` 拆成 `R1 + R2`，數學上 `√R1 + √R2` 反而大於等於 `√(R1 + R2)`，還得多付 30fps 影像跨行程 IPC 成本。

白白吃到跨行程紅利的，是本來就常駐的 `system_server` 跟系統服務。

## 還沒升 Android 17／18 的舊板子，能先偷學啥

這系列現場的板子大多還停在 Android 10～15，沒辦法直接吃新制，但我覺得有四件事現在就能抄來用（再次提醒，千萬別靠呼叫 `System.gc()` 偷吃步）。

第一件是別再迷信 `heaptargetutilization=0.7`，舊機真正動得到的是 `heapminfree`、`heapmaxfree` 跟 `foreground-heap-growth-multiplier`（顯式覆寫倍率是 `覆寫值 + 1`，設 `2.0` 才是 3 倍；沒覆寫且開 `ro.config.low_ram=true` 就鎖死 1 倍）。

第二件是在 app 層自己做輕量的「無人待機縮容」：連續 30～60 秒沒臉經過時，釋放非核心的 UI 縮圖、註冊預覽或重試暫存池（核心 3 槽鐵碗繼續留著不動），用應用層狀態機模擬 pure time triggering。

第三件是把 OTA、人臉註冊、工程設定這類偶發型功能做成獨立短命工作或跑完即收行程，別讓它處理完一波大物件後永遠癱在背景佔 ZRAM。

第四件是提前把監控腳本戒掉 `dumpsys meminfo` 的 `Dalvik Heap Size` 跟 `Heap Free`。新制底下 `Dalvik Heap Size` 回報的是 `Runtime.totalMemory()`（即 `growth_limit`，已經不是 `target_footprint`），`Heap Free` 也跟著變成 `Runtime.freeMemory()`（`growth_limit - allocated`，官方還加註未來更新仍可能改動），繼續拿它們畫警報線只會瘋狂誤報；直接改盯 `Dalvik Heap Private Dirty`、`Native Heap Private Dirty`、`TOTAL PSS` 跟 `Heap Alloc` 就穩了。

## 真上 Android 17／18 板子之後，怎麼驗收才算過關

官方目前建議拿實體 Pixel 的 Android 17（Android 17 模擬器未開），或 Android 18 Beta 的實機或模擬器來測。等之後有新工控板能上機，我會盯四個指標：

先開 Perfetto 勾 `dalvik` tag，確認 `HeapTaskDaemon` 裡的 `threshold check task` 有沒有在無人待機時準點跑起來，以及 `kGcCauseForNativeAlloc` 是不是大多落在 young GC。

接著拉 `/sys/block/zram0/mm_stat`（對照 `orig_data_size`、`compr_data_size` 跟實際吃掉實體 ram 的 `mem_used_total`）與 `/proc/pressure/memory`（它沒有 stall 次數，要看的是 `some`／`full` 的 `avg10`／`avg60`／`avg300` 佔比與單位時間 `total` 微秒 `us` 斜率），確認壓縮負擔跟停頓真的往下掉。

再跑一次連續 280ms 刷臉壓力測試，確認 P99 推論延遲裡沒有被 Full GC 插針。

最後一樣是 720 小時不重開機烤機，`TOTAL PSS`、`Native Heap Private Dirty` 跟 `Dalvik Heap Private Dirty` 三條線斜率貼近 `0`，`0` 次 OOM、`0` 次 LMKD 誤殺。沒看到這幾組數字之前，前面推的算式都只能當參考。

> **Android 18 Time-based GC 三部曲**：[上篇（原理與 AOSP 17 r2 原始碼）](https://boochlin.com/?p=1736)｜[中篇（App／JNI 遷移排雷）](https://boochlin.com/?p=1743)｜下篇（2GB 爛裝置系統重調）

## 參考資料

- [How it works: time-based garbage collection triggering (Android Developers Blog)](https://developer.android.com/blog/posts/time-based-garbage-collection-triggering)
- [Android 爛裝置想跑人臉辨識0 – 到底有多爛？](https://boochlin.com/?p=401)
- [Android 爛裝置想跑人臉辨識1 – 評估第一](https://boochlin.com/?p=461)
- [Android 爛裝置想跑人臉辨識2 – 記憶體優化：無用系統服務徹底剔除](https://boochlin.com/?p=416)
- [Android 爛裝置想跑人臉辨識3 – 系統優化：ZRAM, SWAP, KSM 擴張最大值](https://boochlin.com/?p=418)
- [Android 爛裝置想跑人臉辨識4 – 記憶體控場師LMKD](https://boochlin.com/?p=431)
- [Android 爛裝置想跑人臉辨識5 – GC 是唯一會關心你 OOM 的好人](https://boochlin.com/?p=453)
- [Android 爛裝置想跑人臉辨識6 – 三路高頻影像流零複製：三倍蓋亞，趕快 GC](https://boochlin.com/?p=912)
- [Android 爛裝置想跑人臉辨識 – GC Thrashing 思路補充](https://boochlin.com/?p=933)
- [Android 爛裝置想跑人臉辨識 番外篇 – 從 50ms 到 3ms：ARM NEON、FastCV 與記憶體極限榨汁指南](https://boochlin.com/?p=1006)
- [Android 18 Time-based GC（上）：翻完 AOSP 17 r2 原始碼，把面積公式、Native 盲區跟跨 Runtime 權衡一次看透](https://boochlin.com/?p=1736)
- [Android 18 Time-based GC（中）：App 與 JNI 遷移排雷手冊，從 Compose 隱形配置到 2GB 門禁機 184 MiB/s 體檢](https://boochlin.com/?p=1743)
