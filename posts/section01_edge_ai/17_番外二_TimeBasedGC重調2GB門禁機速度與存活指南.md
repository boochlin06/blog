# Android 爛裝置想跑人臉辨識 番外二 – Time-based GC 廢掉四顆舊參數之後，2GB 門禁機要怎麼重調才更耐操

> 原文網址：https://boochlin.com/?p=1770
> 發布日期：2026-12-29
> 文章編號：1770

![FOUR KNOBS DEAD. TWO RULES LEFT.](../../assets/images/godfather_timebased_gc_2gb_cover.webp)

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

`heaptargetutilization`、`heapminfree`、`heapmaxfree`、`heapstartsize` 全部失效，只剩 `heapgrowthlimit` 跟 `heapsize` 兩條硬護欄還活著。

其實回頭用舊制公式驗算一下，我也沒什麼好捨不得的。

舊制算式是 `delta = live × (1 / 0.7 - 1)`，先夾在 `[8m, 16m]` 之間，再乘上前景倍數 `1 + 2 = 3`。算出來 `0.7` 這個數字根本只在 live heap 介於 `18.7 MiB` 到 `37.3 MiB` 之間才真的生效。

鐵碗穩態 `live = 15 MiB` 的時候，舊公式被 `heapminfree=8m` 頂死，前景實際放行到 `24 MiB` 的未回收區間（整塊 heap 衝到 `39 MiB`）；而我在第 5 篇 log 看到的 `67MB/75MB` 高水位，又撞到 `heapmaxfree=16m` 的上限，前景直接放到 `48 MiB`。

說穿了，我以前調的那顆 `0.7` 大半輩子根本沒上班。

## 把系列實測基線塞進官方公式，算給自己看

新制公式很乾脆，門檻面積固定等於 `0.5 × cpu_cost × M`，穩態配置速率 `R` 下，回收間隔 `Δt = √(cpu_cost × M / R)`，容忍垃圾量 `ΔB = √(cpu_cost × M × R)`；如果 app 突然配置完 `B` 大小就進入待機，純時間啟動的等待秒數則是 `t_idle = threshold / B`。

底下直接拿系列實測數字代進去。`M` 先用 ART 看得到的整機總量 `1,864.4 MiB`；Full／CC GC 的成本先拿第 5 篇 log 裡 concurrent GC 的 `total ~400ms`（嚴格說是 wall-clock 時間，不等於公式要的 GC thread CPU time，這邊先當保守上界粗估）；Young GC 目前這台板子沒實測過，先抓常見的 `40ms`（`0.04s`）當推演對照。

以下「回收 `ΔB`」與「`Δt`」皆為官方公式推演值：

| 情境（實測來源） | 配置率 `R` | Full GC (`400ms`) `ΔB` / `Δt` | Young GC (`40ms`) `ΔB` / `Δt` |
| --- | ---: | ---: | ---: |
| 鐵碗極穩態 | `0.1 MiB/s` | `8.6 MiB` / `86.4s` | `2.7 MiB` / `27.3s` |
| 一般 UI 輕負載 | `1.0 MiB/s` | `27.3 MiB` / `27.3s` | `8.6 MiB` / `8.6s` |
| 中等配置抖動 | `10.0 MiB/s` | `86.4 MiB` / `8.6s` | `27.3 MiB` / `2.7s` |
| 舊 ToF 回呼炸裂（`#1743`） | `61.5 MiB/s` | `214.2 MiB` / `3.5s` | `67.7 MiB` / `1.1s` |
| 未池化雙鏡拷貝（`#912`） | `90.0 MiB/s` | `259.1 MiB` / `2.9s` | `81.9 MiB` / `0.9s` |

看這張表馬上懂一件事。

如果 code 還是每幀狂 new `61.5 MiB/s` 到 `90 MiB/s`，弱 A53 上單次 Full GC 要吃 `400ms`，ART 為了省 cpu 反而會一路把垃圾門檻推到 `214 MiB`～`259 MiB`。

直接撞穿 `128m`／`160m` 的 `heapgrowthlimit` 硬牆，現場卡死或 OOM。

要是 manifest 還掛著 `android:largeHeap="true"`（`256m`），它就真的敢一路吃滿快三成可用 ram，順手把整台機器送給 LMKD。

反過來說，只要守住鐵碗 `0.1`～`1.0 MiB/s`，Young GC 只要 `2.7`～`8.6 MiB` 就會順順收掉，比舊制前景硬塞 `24 MiB` 還瘦得多。

## 工控板實際踩到的兩個盲區：分母算錯跟 Native 不計時

搬到這種雙鏡門禁機上，算式有兩個地方跟手機很不一樣。

第一個是分母沒扣掉釘死的記憶體。

我在第 3 篇提過相機 ION／DMA-BUF 是 kernel 釘死的 Non-LRU 頁面，加上核心跟 AI 權重，這篇拿一個工控常見水位來推演：假設合計鎖死大約 `1,064 MiB`，實際能讓系統跟 app 彈性周轉的空間只剩約 `800 MiB`。

偏偏 ART 公式看的是 `total_device_memory`，它以為手上有 `1,864 MiB`。

拿 `1,864.4 / 800` 算一下，門檻面積直接被高估 **`2.33 倍`**（Full GC 從 `160.0` 膨脹到 `372.9 MiB·s`）。套進平方根之後，容忍的未回收記憶體被放大 **`1.53 倍`**，待機時間也慢了 **`2.33 倍`**。

ART 以為你在開 2GB 小轎車，其實後車廂早就鎖死一噸的相機跟模型了。

還沒改 ART 源碼之前，我會直接把僅存的兩條硬護欄收緊：拔掉 `android:largeHeap="true"`，把 `dalvik.vm.heapgrowthlimit` 壓回 `96m`～`128m`，`dalvik.vm.heapsize` 壓在 `128m`～`160m`。我寧可讓有 bug 的程序早點撞牆曝屍，也不要它默默把整機頁快取吃乾。

第二個是 native 門檻通知的盲區。

官方文件講得很白：native 門檻進度只有在 ART 收到 native allocation 通知時才會併入計算，純粹靠時間流逝或是平常配置一般 Java 物件，**完全不會把 native 進度算進去**。

翻譯成門禁機的現場畫面就是：最後一個員工刷完臉走掉，大門口進入待機，如果某個 Java wrapper 身上還綁著一塊大 native buffer 沒釋放，就算你等十個小時，pure time triggering 也不會幫你把這塊 native 垃圾踢出去。

(老實說這點蠻容易漏掉的。)

第 6 篇的 0-new 鐵碗池跟顯式 `close()`，在新制底下反而更不能偷懶。

## ZRAM、LMKD 跟那 90% 的待機時間

講完壞消息，這個機制對 2GB 門禁機還是有一個超補的紅利。

我在第 3 篇跟第 4 篇一直很頭痛一件事：系統常駐服務跟背景小工具在舊制底下，只要配置完沒撞到 `target_footprint`，那堆死物件就永遠卡在記憶體裡；`kswapd` 看到壓力上來，還得花弱 A53 的 cpu 把這些垃圾壓進 `256MB LZ4 ZRAM`，等到哪天再解壓回來，白白拉高 PSI stall 去引爆 LMKD。

現在換成 time-based triggering，純時間門檻會自己往下掉。

用官方公式推演，Young GC（`40ms`，`threshold = 37.3 MiB·s`）下，背景或待機殘留 `4 MiB` 垃圾大概 **`9.3 秒`** 就會自動被收掉；殘留 `10 MiB` 只要 **`3.7 秒`**（就算升級成 Full GC，也是 **`37.3 秒`** 內掃乾淨）。這等於把原本要丟進 ZRAM 壓縮的死資料，在進 ZRAM 之前就提前清空了。

所以對應的 kernel 參數不用再像以前那樣緊張。`swappiness` 維持在第 3 篇克制的 `40`～`60` 就好，LMKD 也不用把 `ro.lmk.psi_partial_stall_ms=200`／`complete=700` 或 `low=900`／`medium=500` 壓得更兇；先讓 ART 待機自動吐空間出來，少一次無謂的 ZRAM 換頁，就多一分 A53 的呼吸空間。

## 怎麼反過來利用它：280ms 刷臉窗、Native Young GC 與 AOSP 魔改

看懂門檻曲線之後，其實可以把新制拿來替自己打工。

第一個是速度。第 9.1 篇把端到端辨識壓到 **`280ms`**，如果這短短 `0.28 秒` 裡 UI 跟辨識結果暫時配出 `4 MiB` 物件，新增面積也才 `0.5 × 0.28 × 4 = 0.56 MiB·s`，連 Young GC 門檻 `37.3 MiB·s` 的六十分之一都不到。

也就是說，只要進爆發前剛收過一輪、累積面積還沒貼近門檻，刷臉那 `280ms` 幾乎可以當作 **0 GC 停頓** 跑完；等人走開回到 90% 的空門待機，幾秒後時間衰減才默默把這些小垃圾清乾淨。爆發期搶時間，待機期還債，這節奏完全對到門禁機的脾氣。

第二個是第 5 篇最痛的 `NativeAlloc concurrent copying GC`，當時一條 log 就吃掉 `396ms`。

新制讓 native allocation 也能挑 throughput 更高的 young GC 來跑，不用每次把整個 heap 重掃一遍。要吃滿這個紅利，app 層要做的是把開機載入的 5,000 人特徵索引等常駐資料一次穩穩放進老年代，別讓短命的影像 wrapper 漏進靜態欄位；只要年輕代乾淨、回收率高，ART 就會乖乖待在數十 ms 的 young GC 軌道裡。

第三個如果真有全封閉 AOSP 改碼權限，我會考慮動兩個地方，但都得先踩穩現實邊界。

一是把 CMA／ION 這塊固定釘死的記憶體量從 ART `Heap` 計算基準的 `total_device_memory` 扣掉，讓公式真的對齊那 `~800 MiB` 可周轉空間，直接解掉 `2.33 倍` 失真。不過要提醒自己，現代 Android 的 ART 已經包進 Project Mainline APEX（`com.android.art`），如果機器有接 GMS 或線上 Mainline 更新，本地 patch 會直接被蓋掉，這招只適合完全封閉、自己簽章出 ROM 的工控機。

二是配合第 9.1 篇的 4 核綁核（Core 0 給 UI／系統、Core 1 RGB、Core 2 ToF、Core 3 AI），透過 `cpuset` 把 `HeapTaskDaemon` 限制在 Core 0。這樣背景 GC 再怎麼跑都不會搶走 Core 1～3 的影像跟推論時間片；但千萬別把 Core 0 排到餓死，萬一 `cpu_cost_of_gc` 被拖長，公式反而會倒過來幫你把門檻墊高。

順帶一提，很多人看到 Marisa Kirisame 那組跨行程平方根 ROI，會手癢想把 `facegate` 拆成 UI 跟推論兩個行程。

在 2GB 板子上我勸你別拆。

多開一個 Android 行程光 Zygote、ART 跟 Binder 基礎開銷就先多吃掉 `25`～`45 MB`，為了省那幾 MB GC 緩衝去吐 `40 MB` 固定 PSS 是倒貼；實際賺到跨行程紅利的是原本就常駐的 `system_server` 跟系統服務。

## 還沒升 Android 17／18 的舊板子，能先偷學啥

這系列現場的板子大多還停在 Android 10～15，沒辦法直接吃新制，但我覺得有四件事現在就能抄來用（再次提醒，千萬別靠呼叫 `System.gc()` 偷吃步）。

第一件是別再迷信 `heaptargetutilization=0.7`，舊機實際有槓桿作用的是 `heapminfree`、`heapmaxfree` 跟 `foreground-heap-growth-multiplier`，調完記得把前景三倍乘算進去。

第二件是在 app 層自己做輕量的「無人待機縮容」：連續 30～60 秒沒臉經過時，釋放非核心的 UI 縮圖、註冊預覽或重試暫存池（核心 3 槽鐵碗繼續留著不動），用應用層狀態機模擬 pure time triggering。

第三件是把 OTA、人臉註冊、工程設定這類偶發型功能做成獨立短命工作或跑完即收行程，別讓它處理完一波大物件後永遠癱在背景佔 ZRAM。

第四件是提前把監控腳本戒掉 `dumpsys meminfo` 的 `Dalvik Heap Size` 跟 `Heap Free`。新制底下這兩欄回報的是 `Runtime.totalMemory()`（也就是 `growth_limit`），不是以前的 `target_footprint`，繼續拿它們畫警報線只會瘋狂誤報；直接改盯 `Java Heap Private Dirty`、`Native Heap Private Dirty`、`TOTAL PSS` 跟 `Heap Alloc` 就穩了。

## 真上 Android 17／18 板子之後，怎麼驗收才算過關

官方目前只建議拿實體 Pixel 的 Android 17 或 Android 18 Beta 來測（Android 17 模擬器還沒打開這個開關）。等之後有新工控板能上機，我會盯四個指標：

先開 Perfetto 勾 `dalvik` tag，確認 `HeapTaskDaemon` 裡的 `threshold check task` 有沒有在無人待機時準點跑起來，以及 `kGcCauseForNativeAlloc` 是不是大多落在 young GC。

接著拉 `/sys/block/zram0/mm_stat` 跟 `/proc/pressure/memory`，比對升級前後的 ZRAM 壓縮總量與 PSI stall 次數是不是真的往下掉。

再跑一次連續 280ms 刷臉壓力測試，確認 P99 推論延遲裡沒有被 Full GC 插針。

最後一樣是 720 小時不重開機烤機，`TOTAL PSS`、`Native Heap Private Dirty` 跟 `Java Heap Private Dirty` 三條線斜率貼近 `0`，`0` 次 OOM、`0` 次 LMKD 誤殺。沒看到這幾組數字之前，前面推的算式都只能當參考。

## 參考資料

- [How it works: time-based garbage collection triggering (Android Developers Blog)](https://developer.android.com/blog/posts/time-based-garbage-collection-triggering)
- [Android 爛裝置想跑人臉辨識1 – 評估第一](https://boochlin.com/?p=461)
- [Android 爛裝置想跑人臉辨識3 – 系統優化：ZRAM, SWAP, KSM 擴張最大值](https://boochlin.com/?p=418)
- [Android 爛裝置想跑人臉辨識4 – 記憶體控場師LMKD](https://boochlin.com/?p=431)
- [Android 爛裝置想跑人臉辨識5 – GC 是唯一會關心你 OOM 的好人](https://boochlin.com/?p=453)
- [Android 爛裝置想跑人臉辨識6 – 三路高頻影像流零複製：三倍蓋亞，趕快 GC](https://boochlin.com/?p=912)
- [Android 爛裝置想跑人臉辨識 番外篇 – 從 50ms 到 3ms：ARM NEON、FastCV 與記憶體極限榨汁指南](https://boochlin.com/?p=1006)
- [Android 18 不再吃 heaptargetutilization：Time-based GC 怎麼算，順便拿自己舊專案掃了一輪](https://boochlin.com/?p=1736)
- [翻開以前寫的 2GB 門禁機專案做體檢：finalize() 裡寫 Thread.join()，每幀還在狂 new 6MB 陣列](https://boochlin.com/?p=1743)
