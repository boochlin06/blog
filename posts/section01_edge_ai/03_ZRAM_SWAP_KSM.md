# Android 爛裝置想跑人臉辨識3 – 系統優化：ZRAM, SWAP, KSM 擴張最大值

> 原文網址：https://boochlin.com/?p=418
> 發布日期：2025-03-25
> 文章編號：418

---

![](https://boochlin.com/wp-content/uploads/2025/05/ChatGPT-Image-May-22-2025-05_20_38-AM.png)

在這台只有 2GB ram、cpu 又只有 1.4GHz 四核的 android 10 門禁機上跑人臉辨識，記憶體真的永遠不夠用，光開機進系統，System Server、SystemUI 加上一堆背景服務就直接吃掉快 1.2GB，剩下的 800MB 還要分給 Camera HAL(雙鏡頭 RGB 加 ToF)、ION buffer 跟演算法模型(光權重就 50MB 再加推論區)，稍微一擠 lmkd 就會把前景主程式砍掉。

當時想法很單純，先求能活著跑完再來談效能，這篇順手記一下我們在 linux kernel 這層把 KSM、傳統 Swap 跟 ZRAM 都測完之後的取捨跟實際設定。

## DMA / ION 緩衝區本來就動不了

先講一個以前很多人會搞混的點(我自己一開始也沒馬上轉過來)，並不是開了 ZRAM 或 KSM 之後，相機畫面跟 AI 模型的記憶體就能一起被壓小。

結果根本不行。

相機 ISP 吐出來的 YUV 畫面、ToF 深度圖，還有 GPU 或 NPU 推論在讀寫的 buffer，底層都是透過 ION / DMA-BUF 機制跟系統要來的，為了讓這些硬體晶片直接高速存取，驅動層會把這些記憶體頁面鎖死在實體 ram 裡面(也就是 Pinned Pages，不可移動的 Non-LRU 頁面)，但 linux kernel 的 Swap 跟 ZRAM 機制只動得了 user space 的 Anonymous Pages，對驅動釘死的 DMA-BUF 完全沒轍。

相機跟 AI 吃的實體 ram 就是硬成本。

一 byte 都省不下來。

所以我能動腦筋的對象從頭到尾就只有旁邊那堆 android 系統背景服務，想法很單純，把那些冷掉的背景服務壓到最小，把乾淨的實體 ram 騰出來給相機跟模型用就好。

## KSM：看起來很省，測完直接關掉

KSM 的概念聽起來其實蠻香的，kernel 背景會有個叫 `ksmd` 的 daemon 定期掃描記憶體，只要看到兩塊 4KB 頁面內容一模一樣，就幫你合併成同一頁再標成 Copy-on-Write，等於憑空變出空間。

我本來還抱了一點期待。

結果實機測完超失望，在我們這台門禁機上 `ksmd` 掃了半天，總共只省下不到 20MB(連 1% 都不到)，原因其實也不難猜，相機 buffer 不能碰、AI 模型不能碰，系統服務裡真的完全一樣的匿名頁面少得可憐，最虧的是 `ksmd` 為了不斷算 hash 比對頁面，在這顆 1.4GHz 4 核弱 cpu 上白白吃掉 5% 到 10% 的使用率，拿 10% 算力去換 20MB 完全不划算。

結論就是直接關掉。

編譯 kernel 的時候直接拿掉，一行都不給它跑。

## 傳統 Swap(eMMC / Flash)：門禁機千萬別開

ram 不夠的時候，傳統 linux 最常見的做法就是從硬碟切一塊出來當 Swap，把冷資料換出去。

但在 7x24 小時沒人顧的嵌入式門禁機上，我個人完全不碰 eMMC / Flash Swap。

第一個問題是寫入壽命(TBW 限制)，eMMC 顆粒能寫的次數就那麼多，門禁機整天開著跑，Swap 頻繁寫入幾個月內就把板載 eMMC 磨爛，整台機器直接變磚開不了機(到時候派人去現場拆機換板子才真的想哭)；第二個問題是延遲太離譜，eMMC 讀寫動輒幾十 ms，ram 是 ns 等級的東西，只要關鍵 thread 踩到一次 eMMC Swap In，畫面直接定格卡住，相機馬上掉幀。

android 原廠平常不開 eMMC Swap 是有道理的。

別手癢自己去掛 Flash Swap。

## ZRAM：弱 cpu 上只能克制著用

前面兩條路都走不通，剩下的就只有 ZRAM。

ZRAM 的邏輯是在 ram 裡面切一塊虛擬區塊，記憶體緊張時把少用的資料靠 cpu 壓縮塞進去，需要用的時候再解壓還原，全程不碰慢吞吞的 eMMC。

不過弱 cpu 上面開 ZRAM 真的不能貪心。

先講壓縮演算法，ZSTD 跟 GZIP 壓縮率確實漂亮(可以壓到 3 到 4 倍)，但在這顆 1.4GHz 弱 cpu 上解壓太吃算力，隨便就飆出 cpu 尖峰，相比之下 LZ4 壓縮比雖然低一點(大概 2.5 到 3 倍)，可是解壓極快、延遲低很多，要穩跑 30fps 即時人臉辨識，我測下來只有 LZ4 及格。

再來是容量大小，一般手機 cpu 夠強動輒開 1GB 甚至 2GB，但說白了 ZRAM 就是拿 cpu 算力去換記憶體空間，在這台 4 核低階板子上開太大，資料頻繁換入換出的時候解壓開銷會直接搶走 AI 推論跟相機 pipeline 的算力，我後來自己壓測抓數字，系統常駐的 System Server、Settings、Launcher 這批背景服務冷資料大概佔 1.1GB，過完 LZ4 壓縮大概落在 250MB 左右。

最後就直接鎖在 256MB(`268435456` bytes)。

這樣剛好把系統背景服務收進去，用很小的 cpu 代價擠出大概 150 到 200MB 的乾淨實體 ram 給相機跟 AI，也不至於把 cpu 拖垮。

## 最後定案的 kernel 與系統設定

下面順手記一下當時在 android 10 改過的設定檔。

自編 linux kernel 的 defconfig 要把 ZRAM 跟現代 Memory Cgroup 打開，確定 KSM 是關的(舊版 `CONFIG_CGROUP_MEM_RES_CTLR` 已經廢棄了，別再填那個)：

```ini
# 啟用 Swap 與 ZRAM 核心支援
CONFIG_SWAP=y
CONFIG_ZRAM=y
CONFIG_ZSMALLOC=y

# 啟用現代 Memory Cgroup（注意：舊版 CONFIG_CGROUP_MEM_RES_CTLR 已廢棄）
CONFIG_MEMCG=y
CONFIG_MEMCG_SWAP=y

# 關鍵決策：關閉 KSM，省下 10% CPU 算力
# CONFIG_KSM is not set
```

接著在 `/vendor/etc/fstab.qcom` 加上 ZRAM 掛載。這邊有個很容易手殘的坑，參數逗號中間不能塞空格，不然 `fs_mgr` 會解析失敗直接掛不起來：

```text
# /vendor/etc/fstab.qcom (緊湊無空格)
/dev/block/zram0 none swap defaults zramsize=268435456
```

最後是開機的 `init.rc`，掛完 Swap 之後把這兩個 vm 參數寫進去：

```text
# 1. 啟用所有 Swap 分割區
swapon_all /vendor/etc/fstab.qcom

# 2. 關閉 Swap 預讀（page-cluster 設為 0）
# 傳統硬碟需要一次預讀 8 頁 (32KB) 減少 seek；ZRAM 沒有機械尋軌時間，設 0 每次只解壓觸發的 4KB，省下不少 CPU 算力
write /proc/sys/vm/page-cluster 0

# 3. 設定換出積極度（設為 60，避免過於頻繁觸發壓縮）
write /proc/sys/vm/swappiness 60
```

`page-cluster` 設成 `0` 我覺得是這組設定裡面最關鍵的一行，ZRAM 本來就在記憶體裡沒啥 seek 成本，沒事一次預讀 8 頁(32KB)只會多做一堆白工浪費 cpu。

設定大概就這些，重點就是 DMA / ION 認命不動、KSM 跟 eMMC Swap 都不開，只留 256MB 的 LZ4 ZRAM 配 `page-cluster=0` 幫背景服務瘦身。

## 參考資料

- Android Low RAM Configuration Guide：https://source.android.com/docs/core/perf/low-ram
- Linux Kernel ZRAM Documentation：https://www.kernel.org/doc/Documentation/blockdev/zram.txt
- Linux Kernel Memory Cgroup (memcg)：https://www.kernel.org/doc/Documentation/cgroup-v1/memory.txt
