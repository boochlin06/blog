# Android 爛裝置想跑人臉辨識4 – 記憶體控場師LMKD

> 原文網址：https://boochlin.com/?p=431
> 發布日期：2025-04-01
> 文章編號：431

---

![](https://boochlin.com/wp-content/uploads/2025/05/ChatGPT-Image-May-22-2025-05_23_36-AM.png)

前面幾篇把沒用到的 system service 砍了一輪，這篇接著記一下 lmkd。是說 daemon 跟 service 到底差在哪，其實也沒必要去深究，以前看鳥哥也是說實務上把這兩者當成同一件事看就好，反正背後就是有支常駐程式在顧著，遇到沒記憶體的時候要想辦法從哪挖出一些空間來用。

一般手機管記憶體的想法很單純，盡量少殺一點，背景多留幾個 cache 住的 app，切畫面體驗才好。不過任何調校都要看實際使用情境，我們這台根本不是手機，只是一台掛牆上的人臉辨識機，板子上就只有 2GB ram(老闆為了省錢不想升到 3GB 也沒辦法)，平常根本不會有人去切 app，整台機器唯一要顧的就只有前景那支人臉辨識程式，其他系統服務或背景 process 只要不是維持辨識核心功能必須要有的，記憶體一吃緊本來就該優先清掉。

目標其實就這麼單純。

## OOM Killer、In-kernel LMK 跟 Userspace LMKD 的歷史混亂

我這邊稍微帶一點歷史，主要是因為在我過去看過的大部分舊 project，甚至在處理這台 android 10 的時候，常常在系統裡看到名字很像的記憶體管理工具，最早我以為同一時間只會有一種在跑，但其實很常有併用的情況(當時真的覺得超混亂)。

因為 android 底層是 linux，最底下本來就有原生的 `OOM Killer`，它的算法很直白，照 `oom_score = (RSS + Page tables + Swap) / (physical + Swap)` 去算(參考 https://blog.csdn.net/u010278923/article/details/105688107 )，基本上誰吃記憶體多就先殺誰，而且直接看剩多少可用記憶體才啟動。這在早期不到 512MB 的手機或是我們這種低記憶體 edge device 上根本來不及反應，等它動手的時候系統差不多也崩潰了。

前傳還沒講完。

因為原生不夠即時也不夠彈性，android 最早就自己弄了 `In-kernel LMK`，提出 [oom_adj_score](https://android.googlesource.com/platform/system/memory/lmkd/+/master/README.md) 把程序分成前景、可見、服務、背景、空這五種情境(分數越低優先權越高，越不容易被殺)，再搭配 `minfree` 方便改門檻。

![](https://boochlin.com/wp-content/uploads/2025/05/image-971x1024.png)

https://boochlin.com/wp-content/uploads/2025/05/image.png

只是這個舊版先天限制還是很多。

除了規則幾乎寫死在 kernel driver 裡面害硬體廠客製很麻煩之外，它底層綁在 `Slab Shrinker API` 上面，遇到大檔案 page cache 負載的時候 `vmscan` 會被拖得很慢，反應還是不夠快(那時候測起來搞超久)。

好啦，扯到這邊也是有點累了。

總之既然寫在 kernel 裡面又笨又難調，後來就改成讓 user space 來決定策略，kernel 專心執行就好，也就是後來的 `Userspace LMKD`。

至於 user space 要怎麼即時知道現在記憶體壓力有多大，早期 android 先導入的是 `vmpressure`，靠觀察 kernel 在 reclaim 頁面時發出的 event 去反推。

![](https://boochlin.com/wp-content/uploads/2025/05/image-1-1024x550.png)

https://boochlin.com/wp-content/uploads/2025/05/image-1.png

老實說這方式有點事後諸葛，肯定會有延遲，一開始我也覺得很奇怪幹嘛先用它，但原因好像也蠻簡單的。

就是因為 `vmpressure` 從 linux kernel 3.14 就開始有了。

後來 kernel 4.20(android 9 實驗支援、android 10 正式變標配，高通 kernel 4.14+ 也有 backport)才引進 `PSI`，在核心裡靠 `psi_memstall_enter` 跟 `psi_memstall_leave` 紀錄任務因為缺記憶體被迫卡住等待的時間比例，分成至少一個任務被延遲的 `some` 跟所有非閒置任務全卡死的 `full` 兩種指標，再讓 `lmkd.c` 去開 `/proc/pressure/memory` 寫入門檻(例如 `"some 150000 1000000"`)並掛上 `epoll`(`EPOLLPRI`)等事件喚醒，完全不用輪詢吃 cpu，精準度跟反應速度才拉上來。

## 這台板子最後壓出來的參數與踩到的坑

我們最後在系統 property 定調的設定如下

```ini
ro.config.low_ram=true
ro.lmk.use_psi=true
ro.lmk.use_minfree_levels=false
ro.lmk.psi_partial_stall_ms=200
ro.lmk.psi_complete_stall_ms=700
ro.lmk.low=900
ro.lmk.medium=500
ro.lmk.critical=0
ro.lmk.kill_heaviest_task=true
```

上面 `200` 跟 `700` 這兩個 stall 數字那時候猶豫過要不要再壓更低，越低確實可以讓 lmkd 提早出來處理，但調太低會害系統一直在反覆開關 process，結果反而更糟，最後就停在這兩個數字。另外 `ro.lmk.low` 預設值是 `1001`(禁用，代表低壓力下不殺任何程序)，這邊改成 `900` 去清 `oom_adj 900-1000` 的 cached apps，`ro.lmk.medium=500` 則是針對中等壓力時去清 `oom_adj 500-800` 的 services；前景辨識主程式的 `oom_adj` 是 `0` 當最後防線，目標就是靠前面積極清掉高 `oom_adj` 的程序，盡量不要走到 `0` 那一步。

除了這塊，Framework 層的 `ActivityManagerService` / `ActivityManagerConstants` 也可以下手看看，檔案在 `frameworks/base/services/core/java/com/android/server/am/ProcessList.java`。

主要是把 `MAX_CACHED_PROCESSES` 從 `32` 改成 `3`，另外把 `getCachedRestoreThresholdKb()` 回傳值改成 `mCachedRestoreLevel / 10`(只留原本 1/10 的一般 cache memory)。

這兩個參數改下去超快就能看到數據變化。

不過直接改這邊也要搭配前面的評估工具在實機上盯著看，因為沒有留 cache process 的問題就是某些看似不起眼、但其實有幫相機串流或 AI 推論做底層支援的背景 service，一旦被頻繁砍掉又重啟，反而會把 cpu loading 衝高。

最後多記一個當時在 android 10 踩到的小故事

當初經過上面一堆調整之後，跑一跑還是偶爾會發現有預期外的 background process 被刪掉，我一開始一直以為是自己 lmkd 參數搞錯，後來盯著 log 看著看著才發現，奇怪，`lowmemorykiller` 怎麼也在運行。這才突破我原本固定的想法，原來 porting 的時候沒注意到，真的有可能同一套系統裡面同時有兩套記憶體管理機制在跑。

底下這幾行指令可以確認板子實際跑在哪種模式

```bash
adb shell ps -A | grep lmkd
adb shell getprop ro.lmk.use_psi
adb shell logcat | grep lowmemorykiller
adb shell logcat | grep lmkd
adb shell ls /proc/pressure/
```

看 logcat 如果印出 `Using psi monitors for memory pressure detection` 就代表是用 PSI，如果是印 `Using vmpressure for memory pressure detection` 就是跑到舊的 `vmpressure` 模式，另外 `/proc/pressure/` 底下也要看得到 `cpu, io, memory` 這些檔案才算核心有支援；編譯設定那邊也要確定把傳統內建 driver 關掉

```ini
CONFIG_ANDROID_LOW_MEMORY_KILLER=n
CONFIG_MEMCG=y
CONFIG_MEMCG_SWAP=y
```

最後展示一下整理完的實測結果，下面是調整前的 `before` 跟全部上完之後的 `final` 對照

```text
before

Total RAM: 1,909,104K (status normal)
 Free RAM:   456,339K (  140,995K cached pss +   251,112K cached kernel +    64,232K free)
 Used RAM: 1,503,496K (1,301,496K used pss +   202,000K kernel)
 Lost RAM:   125,250K
     ZRAM:    44,240K physical used for   225,168K in swap (  524,284K total swap)
      KSM:    26,640K saved from shared       828K              20,964K unshared;     6,096K

final

Total RAM: 1,909,104K (status normal)
 Free RAM: 1,135,724K (   56,072K cached pss +   609,924K cached kernel +   469,728K free)
 Used RAM:   804,931K (  641,123K used pss +   163,808K kernel)
 Lost RAM:   137,107K
     ZRAM:    39,672K physical used for   212,468K in swap (  262,140K total swap)
      KSM:     2,872K saved from shared        72K              14,204K unshared;       572K volatile
```

`Used RAM` 直接從 `1,503,496K` 壓到 `804,931K`，`Free RAM` 拉到 `1,135,724K`，總算把記憶體空間挖出來了。
