# 【全文譯註】Android 18 Time-based GC 運作原理：How it works: time-based garbage collection triggering

> **文章編號**：`1786`（https://boochlin.com/?p=1786）｜**發布日期**：`2026-12-30 01:39:46`｜**原文網址**：https://developer.android.com/blog/posts/time-based-garbage-collection-triggering

> **原文出處與三部曲導覽**：本文完整翻譯自 Android Developers' Blog [《How it works: time-based garbage collection triggering》](https://developer.android.com/blog/posts/time-based-garbage-collection-triggering)（作者：Richard Uhler，2026-12-17），正文忠實還原原架構與圖影，譯者導讀與 5 則實戰譯註以獨立區塊隔開。｜延伸閱讀：[上篇：AOSP 17 r2 原始碼 (#1736)](https://boochlin.com/?p=1736)｜[中篇：App／JNI 遷移排雷 (#1743)](https://boochlin.com/?p=1743)｜[下篇：2GB 門禁機系統重調 (#1770)](https://boochlin.com/?p=1770)

> **Boochlin 導讀前言**
>
> 三部曲寫完之後，我自己回頭查那幾張 Perfetto trace 跟算式，還是覺得手邊缺一份沒拆碎的完整版本。
>
> 所以乾脆把官方那篇整份直譯下來留著對照。
>
> 正文我不亂加私貨，結構、圖表跟動畫都直接接原始內容。我自己翻 AOSP 17 `r2` 原始碼看到、跟平常寫 2GB 裝置會撞到的眉角，就另外放進導讀跟這五則譯註裡。
>
> 想看實戰跟改 code 的話，直接跳去三部曲比較快。

---

Android 正在從根本上改變 Android Runtime（ART）管理下 app 觸發垃圾回收（garbage collection）的方式。以時間為基礎的垃圾回收觸發機制（time-based garbage collection triggering），將取代複雜的目標使用率調校旋鈕及其伴隨的種種限制，改為自動在垃圾回收成本與記憶體節省之間取得平衡。這套機制預計在 Android 18 及以上版本的裝置預設啟用，並統一套用到所有 app，不論其 `targetSdk` 為何。

時間導向觸發機制將「距離上一次回收過了多久」納入考量，藉此解決 ART 長年採用使用率導向（utilization-based）觸發策略所帶來的許多挑戰。

這項機制最初在 Android 17 加入 ART，作為裝置製造商可選配的功能。計畫中的 Android 18 預設變更不會影響 Android 17 以下的裝置。執行 Android 17 的 Pixel 裝置已經啟用它，因此 app 開發者現在就能在跑 Android 17 的 Pixel 實機上（而非 Android 17 模擬器），或是在 Android 18 Beta 的裝置與模擬器上測試自己的 app。

在參與 Android 17 Beta 的 Pixel 裝置測試中，初始版本的時間導向觸發機制在各個受測 RAM 容量下，都減少了系統壓縮非作用中記憶體以釋放 RAM 所花的 CPU 時間。記憶體較少的裝置也觀察到較少的低記憶體殺行程（low-memory app kills）與冷啟動次數。記憶體最吃緊的裝置除了上述改善外，UI 效能也變得更順暢。實際結果會因裝置、硬體組態與 app 工作負載而異。這套機制能達成全系統效益，關鍵在於 app 處於高頻配置期間會放大 heap 大小，而在閒置或配置率較低時自動縮減 heap 大小。

## 給開發者的關鍵重點

在深入探討時間導向垃圾回收觸發的技術動機與運作原理前，先列出三個對 app 開發者最實用的重點。

#### 降低頻繁配置與丟棄（allocation churn）

app 裡的垃圾回收活動與配置的位元組總量成正比。無論是否切換成時間導向觸發，減少 allocation churn 都是降低回收次數最有效的方法之一。你可以善用 Perfetto 的 [ART Allocation Profiling](https://perfetto.dev/docs/data-sources/native-heap-profiler#art-allocation-profiling)，找出 app 內最有影響力的改善熱點，降低配置波動與垃圾回收負荷。

時間導向觸發改變了「減少 allocation churn」所呈現的效益。沒有啟用時，降低 allocation churn 只會減少回收次數，不會影響 heap 使用率或總 heap 大小。啟用後，降低 allocation churn 同時還會提高 heap 使用率並降低總 heap 大小。反過來說，在 app 高頻配置期間，你會看到較低的 heap 使用率與較大的總 heap 大小。這是因為時間導向觸發會拿額外的 heap 空間暫存可能已不可達的物件，好在高配置率期間減少回收次數；一旦配置率回落，heap 大小就會自動縮小。

#### 避免呼叫 `System.gc()` 或 `Runtime.gc()` 主動觸發回收

[`System.gc()`](https://developer.android.com/reference/java/lang/System#gc()) 與 [`Runtime.gc()`](https://developer.android.com/reference/java/lang/Runtime#gc()) 主要設計給測試用途，任意呼叫極可能嚴重拖垮效能。原因是主動觸發的回收屬於昂貴的完整壓縮回收（full, compacting collection），與 ART 自動觸發的正常併發回收（concurrent collection）截然不同。時間導向觸發的導入提供了更強的理由避免手動觸發回收——手動觸發會直接繞過時間導向機制所追求的整機效率最佳化。

#### 不要使用 `Runtime.totalMemory()` 或 `Runtime.freeMemory()` 預測垃圾回收行為

在時間導向觸發下，[`Runtime.totalMemory()`](https://developer.android.com/reference/java/lang/Runtime#totalMemory()) 回傳的是 heap 的成長上限（growth limit），而不是目標記憶體足跡（target footprint），不過這項行為在未來更新仍可能調整。你不能再把它當作預測下次何時會觸發 GC 的可靠指標，因為觸發條件已改為較複雜地同時取決於「已配置位元組數」與「距離上次回收經過的時間」。[`Runtime.freeMemory()`](https://developer.android.com/reference/java/lang/Runtime#freeMemory()) 也受到相同影響。你仍然可以用 `Runtime.totalMemory()` 減去 `Runtime.freeMemory()` 來代表目前已配置物件所佔用的記憶體量。

[`dumpsys meminfo`](https://developer.android.com/tools/dumpsys#meminfo) 中 Dalvik Heap 區段的 `Heap Size` 與 `Heap Free` 欄位分別對應 `Runtime.totalMemory()` 與 `Runtime.freeMemory()`，因此也會受到切換影響。`Heap Alloc` 欄位則維持顯示已配置物件佔用的記憶體量。若要理解並改善總體記憶體用量，請參考 [Overview of memory management](https://developer.android.com/topic/performance/memory)，裡頭有比 `dumpsys meminfo` Dalvik Heap 統計值更合適的指標。

> **Boochlin 譯註一：`Runtime.totalMemory()` 跟監控告警**
>
> 講白了，`totalMemory()` 以後只給你一個上限數字。
>
> 我以前也習慣順手印 `dumpsys meminfo` 的 `Heap Size` 跟 `Heap Free` 來抓記憶體趨勢，但只要切換到 time-based，這兩個欄位其實就只剩 `growth_limit` 跟它減去已配置量之後剩下的差值，根本看不出離下次 GC 還有多遠。
>
> 拿這兩個設告警肯定誤報。
>
> 現在我自己要看 app 記憶體，只留 `Heap Alloc` 跟 `Private Dirty`，真的要追 GC 時機，就乖乖開 Perfetto 看 `HeapTaskDaemon`。

以上就是給 app 開發者的關鍵重點。如果你對細節有興趣，接下來會深入拆解時間導向觸發背後的動機與運作方式。

## 使用率導向垃圾回收觸發（Utilization-based triggering）

要理解時間導向觸發的動機，得先看懂 ART 長期沿用的使用率導向策略內部是怎麼運作的，以及它有哪些問題。

在使用率導向策略下，ART 會試著把 heap 上不可達物件的總大小限制在存活物件（live objects）總大小的固定比例內，同時受限於幾個額外上下界。總共有七顆調校旋鈕在控制這個行為。以下是這七顆旋鈕的摘要、[一台 6 GB 手機的參考數值](https://android.googlesource.com/platform/frameworks/native/+/fad6ef537b/build/phone-xhdpi-6144-dalvik-heap.mk)，以及決定**目標記憶體足跡（target footprint）**（也就是 ART 允許 heap 長到多大才觸發下一次回收）的偽碼。

- `heapsize`（例如 512m）：允許給 large-heap app 使用的最大 heap 大小。
- `heapgrowthlimit`（例如 256m）：允許給一般（非 large-heap）app 使用的最大 heap 大小。
- `heapstartsize`（例如 16m）：app 剛啟動時採用的初始 target footprint。
- `heaptargetutilization`（例如 0.5）：存活物件應該佔總 heap 大小的最低比例。
- `heapminfree`（例如 8m）：target footprint 超過存活 heap 大小的最小差額。
- `heapmaxfree`（例如 32m）：target footprint 超過存活 heap 大小的空間上限差額。
- `foreground-heap-growth-multiplier`（例如 2）：當 app 處於前景時，用來放大 target footprint 餘裕的倍率係數。

app 啟動時：

```text
growth_limit = heapgrowthlimit
if is_large_heap_app:
  growth_limit = heapsize
target_footprint = heapstartsize
```

每次回收完成時：

```text
delta = bytes_allocated × (1.0 / heaptargetutilization − 1.0)
delta = min(delta, heapmaxfree)
delta = max(delta, heapminfree)
if foreground:
  delta = delta × (1 + foreground-heap-growth-multiplier)
target_footprint = bytes_allocated + delta
if target_footprint > growth_limit:
  target_footprint = growth_limit
```

> **Boochlin 譯註二：`low_ram` 機器的前景倍率例外**
>
> 看到 `foreground-heap-growth-multiplier` 設 `2` 變三倍，蠻多人會以為低階機也照這個乘。
>
> 其實不是。
>
> 我翻 `runtime.cc` 的 `is_low_memory_mode_` 時看到，只要裝置開了 `ro.config.low_ram=true` 又沒額外覆寫這個倍率，ART 會自己把前景倍數壓回 `1.0f`，不會幫你放到三倍。
>
> 調 2GB 機器之前先確認這條旗標，不然算紙上數據會跟實機差一截。

為了更直覺看出垃圾回收觸發與存活 heap 大小的關係，以下是一張 [system trace](https://developer.android.com/topic/performance/tracing)，呈現一個以固定高速率持續配置的 app 在前景運作時的 heap 變化（存活 heap 先升後降）：

<figure><img src="https://developer.android.com/static/blog/assets/01_Foreground_Utilization_fefd6f5b2e_Z1HgexX.webp" alt="Perfetto system trace of a foreground demo app over 1 minute 23 seconds showing HeapTaskDaemon collection slices, Heap size (KB) growing toward 256 MB and dropping back down, and Reclaimed (MB) annotated with markers A, B, C, and D illustrating the heapminfree, heaptargetutilization, heapmaxfree, and heapgrowthlimit regimes." loading="lazy" decoding="async" style="width:100%;height:auto;border-radius:8px;" /><figcaption>圖 1：前景 demo app 在使用率導向觸發下的 Perfetto trace（1 分 23 秒），A/B/C/D 標記分別對應 <code>heapminfree</code>、<code>heaptargetutilization</code>、<code>heapmaxfree</code> 與 <code>heapgrowthlimit</code> 區間。（圖片來源：Android Developers' Blog）</figcaption></figure>

垃圾回收器會在 `HeapTaskDaemon` 執行緒上併發執行。`HeapTaskDaemon` 軌道顯示花在回收上的 CPU 時間，`Heap size (KB)` 顯示 heap 大小，`Reclaimed (MB)` 則顯示每次回收釋放了多少記憶體。偽碼裡的 `target_footprint` 會表現為開始執行回收當下的 heap 大小，而 `delta` 則對應每次回收釋放的位元組量。

在這個例子裡 app 位於前景，因此會套用前景成長倍率。從 trace 上可以清楚看到多個旋鈕的影響：

- `heapminfree`：在 trace 最開頭極短的一段時間（A），`Reclaimed (MB)` 維持在約 24 MB，來源是 `heapminfree` 的 8 MB × 3（前景成長倍率）。注意這個階段回收開銷特別沉重；如果沒有 `heapminfree`，回收頻率會更高。`heapminfree` 的作用就是避免 heap 還很小的 app 陷入過度頻繁的回收。
- `heaptargetutilization`：接著一小段時間（B），`Reclaimed (MB)` 穩定上升。這時是 0.5 的 `heaptargetutilization` 正在生效，`Reclaimed (MB)` 大約落在存活 heap 大小的 2 到 3 倍之間。理論上應該精準等於 3 倍：`(1/0.5 − 1) × 3`。理論上在這個區間內，使用率導向策略會達成它的設計目標——每配置一個位元組的回收成本維持常數。
- `heapmaxfree`：trace 前半段絕大多數時間（C），`Reclaimed (MB)` 穩穩停在 96 MB 左右，來源是 `heapmaxfree` 的 32 MB × 3（前景倍率）。`heapmaxfree` 的主要目的是限制不可達物件能佔用多少 heap 空間，在這個例子裡就是上限 96 MB。
- `heapgrowthlimit`：在 trace 中段（D），256 MB 的 heap 成長上限開始介入。每當 heap 大小撞上這個上限，回收就會啟動，且後續配置會阻塞直到回收結束。如果這是 large-heap app，它會一路長到 512 MB 的 `heapsize` 才被截斷。`heapgrowthlimit` 與 `heapsize` 特別適合用來限制 memory leak 對整個系統造成的損害；如果回收後仍無法把存活 heap 壓在上限以下，app 就會以 `OutOfMemoryError` 崩潰。

以下是完全相同的情境，只是改在背景行程中執行（此時不會套用 `foreground-heap-growth-multiplier`）：

<figure><img src="https://developer.android.com/static/blog/assets/02_Background_Utilization_1ff8e7bfde_GMkIJ.webp" alt="Perfetto system trace of the same demo app running in the background over 1 minute 4 seconds, showing much denser HeapTaskDaemon collection slices, a tighter Heap size (KB) sawtooth, and Reclaimed (MB) remaining flat near the 32 MB heapmaxfree limit after the initial collection." loading="lazy" decoding="async" style="width:100%;height:auto;border-radius:8px;" /><figcaption>圖 2：同一個 demo app 改在背景執行的 Perfetto trace（1 分 4 秒），可看到更密集的 <code>HeapTaskDaemon</code> 回收切片與壓平在 32 MB 左右的 <code>Reclaimed (MB)</code>。（圖片來源：Android Developers' Blog）</figcaption></figure>

這個 app 很快就撞上 32 MB 的 `heapmaxfree` 上限，最後變成每配置 32 MB 就觸發一次回收。

注意在 trace 最開頭，target footprint 明顯高出許多。這跟 app 剛啟動時採用另一套以 `heapstartsize` 為基礎的首次回收觸發機制有關。在這個例子裡，第一次回收直到大約配置 192 MB 時才觸發。後面的〈首次回收的特殊處理〉小節會解釋為什麼它對不上 16 MB 的 `heapstartsize` 設定。

#### 垃圾回收調校不當的後果

為使用率導向觸發的調校旋鈕設定合理數值至關重要，否則裝置上的使用者體驗會受到嚴重衝擊。

如果垃圾回收太過激進，回收作業會吃垮可用 CPU 資源並拖慢整個系統。以下並排影片比較了通知卡頓測試（notification jank test）在調校合理（左）與過度激進（右）時的差異。你可以清楚看出，回收過於激進時捲動慢得多，整項測試完成時間也拉長不少。

<figure><video src="https://developer.android.com/static/blog/assets/videos/03_Too_Much_Gc_84fad94b26/03_Too_Much_Gc_84fad94b26.mp4" autoplay loop muted playsinline controls style="width:100%;height:auto;border-radius:8px;"></video><figcaption>影片 1：左：調校得當。右：過度頻繁的垃圾回收。（影片來源：Android Developers' Blog）</figcaption></figure>

反過來說，如果垃圾回收不夠積極，不可達物件就會越堆越多，製造記憶體壓力，進而引發 page faults 與停頓。以下並排影片展示了裝置處於記憶體壓力下，使用者在 app 間切換時，回收過於寬鬆帶來的影響。左側使用合理調校值，右側則把回收力度壓到最低；減少回收次數帶來的額外記憶體壓力，讓 app 載入明顯變慢。

<figure><video src="https://developer.android.com/static/blog/assets/videos/04_Not_Enough_Gc_aa8c799ed9/04_Not_Enough_Gc_aa8c799ed9.mp4" autoplay loop muted playsinline controls style="width:100%;height:auto;border-radius:8px;"></video><figcaption>影片 2：左：調校得當。右：垃圾回收不足。（影片來源：Android Developers' Blog）</figcaption></figure>

#### 調校難題

對裝置製造商而言，使用率導向觸發的這組調校旋鈕一點都不直覺。例如：

- `heaptargetutilization` 應該設成 0.5、0.75 還是 0.9？哪個值代表更積極的回收，哪個代表吃更多記憶體？從 0.5 調到 0.75 的差異，比從 0.75 調到 0.9 更大還是更小？
- `heaptargetutilization` 在 `heapminfree` 與 `heapmaxfree` 範圍以外根本不生效。那 `heapmaxfree` 到底要開到多大，`0.5` 的 `heaptargetutilization` 才會起作用？
- 預設前景成長倍率設為 2，對應的其實是 3 倍放大。這種情況下把 `heapmaxfree` 設為 32 MB，前景 app 實際得到的上限是 96 MB 而非 32 MB；把 `heaptargetutilization` 設為 0.5，前景 app 實際使用率會更接近 30% 而非 50%。
- 如果裝置製造商想把回收調得更積極以節省記憶體，應該要調小 `heapsize`、調小 `heapgrowthlimit`、調小 `heapstartsize`、調小 `heapminfree`、調小 `heapmaxfree`、調高 `heaptargetutilization`，還是以上某種組合？
- 如果 8 MB 的 `heapminfree` 跟 32 MB 的 `heapmaxfree` 適合今天的裝置，那它們同樣適合十年前的裝置，或是十年後的裝置嗎？如果不適合，這些旋鈕又該多久更新一次？

[`art/runtime/gc_configuration.md`](https://android.googlesource.com/platform/art/+/refs/tags/android-17.0.0_r1/runtime/gc_configuration.md) 的調校文件本身就承認了部分旋鈕的侷限，裡面的高階指引也並沒有清楚說明[那些預設值](https://android.googlesource.com/platform/frameworks/native/+/fad6ef537b/build/)當初是怎麼挑出來的。例如：

- `heaptargetutilization`：文件說它是主要旋鈕，但在 2 GB 與 6 GB 裝置的預設設定下，`heaptargetutilization` 只涵蓋大約 10% 的存活 heap 區間，其餘範圍全都由 `heapminfree` 跟 `heapmaxfree` 主導。
- `heapminfree`：文件認為這個值最好由垃圾回收器根據實際資料（例如執行緒數量與剩餘 root set 大小）動態計算。2 GB 與 6 GB 裝置的預設值分別是 512 KB 與 8 MB。
- `heapmaxfree`：文件寫道目前並不清楚這個參數是否還有存在價值，建議直接設成接近最大 heap 大小。但 2 GB 與 6 GB 裝置的預設值卻分別只有 8 MB 與 32 MB，離 512 MB 的最大 heap 差得非常遠。

調校垃圾回收的其中一大難題，在於它的效果取決於執行中 app 的存活 heap 大小。`heapminfree` 只影響存活 heap 小的 app，`heapmaxfree` 只影響存活 heap 大的 app，而 `heaptargetutilization` 只影響夾在中間的那一群。不同使用者跑的 app 不同、存活 heap 大小不同，看到的調校效果也跟著不同；就算是同一位使用者，在不同使用情境下也會有同樣問題。裝置製造商到底該針對哪種特定行為與情境來調校？

垃圾回收調校也會被 app 的配置率影響。如果一個 app 的配置速率翻倍，它觸發的回收次數也會翻倍；如果 app 生態的配置行為隨著時間轉變，原本做好的裝置調校就會跟著走鐘。

另一個挑戰是，回收負荷也取決於 ART 裡回收器實作的最佳化程度。如果一台裝置原本是針對 [Concurrent Copying（CC）回收器](https://source.android.com/docs/core/runtime/gc-debug#art_gc_overview)調校好的，後來 ART [釋出最佳化後的 Concurrent Mark-Compact（CMC）回收器](https://developer.android.com/blog/posts/android-16-qpr-2-is-released)，那組調校參數就應該重新檢討。就連隨 Mainline 更新釋出的 bug 修正，都可能干擾原本精心調好的旋鈕。舉例來說，ART 中[某個 `concurrent_start_bytes` 處理邏輯的修正](https://android.googlesource.com/platform/art/+/e9feb3acb53422c82e27dc69c047df21a4957f12)，就有讓垃圾回收相對更積極的副作用。若要維持最佳調校，裝置廠就得把這些變動通通算進去並持續更新參數。

Android 平台依裝置等級提供預設調校旋鈕。例如 [`frameworks/native/build/phone-xhdpi-2048-dalvik-heap.mk`](https://android.googlesource.com/platform/frameworks/native/+/fad6ef537b/build/phone-xhdpi-2048-dalvik-heap.mk) 是在 2012 年第一批 2 GB 裝置上市時加入的；4 GB 與 6 GB 的設定直到 2019 年才補上，比市面上出現 4 GB、6 GB 與 8 GB 裝置晚了好幾年；之後這七年裡，也一直沒有針對 12 GB 或 16 GB 裝置的新設定。這些參考值顯然很難跟上這段期間 app 行為、Android 平台實作與裝置硬體能力的演變。

隨著時間推移，app 越長越大，ART 的回收器也不斷最佳化，使用率導向觸發天然會往「不夠積極」的方向偏移：存活 heap 變大拉高了 target footprint，單次回收所需 CPU 則下降。這代表同一組調校參數在今天其實比十年前更不積極。裝置製造商當然可以選擇調得更緊，藉此吃下這些最佳化紅利並改善 CPU 與 RAM 用量（在 RAM 成本高昂的當下尤其誘人），但在使用率導向架構下，這需要額外投入不少人力去手動調整。

現實情況是，你不可能定義出一組靜態參數，讓它在各種真實 app 工作負載下都表現穩健。它牽涉太多變數：裝置有多少記憶體、回收器有多高效率、使用者怎麼用手機、背景跑了哪些 app、存活 heap 多大、配置率多快。這些變數的變化速度，多半遠快於調校旋鈕能被更新的頻率。使用率導向策略的這項根本限制，正是導入時間導向垃圾回收觸發機制的一大動機。

#### 跨行程的投資報酬率不一致

在論文 [*Optimal heap limits for reducing browser memory use*](https://dl.acm.org/doi/10.1145/3563323) 中，Marisa Kirisame 等人指出了同時替多個 heap 各自獨立設定上限所造成的次佳行為。同樣的問題也發生在使用率導向觸發機制在 Android 上同時管理多個 app heap 大小的時候。

以下圖表模擬了四個不同 app 在使用率導向觸發下同時執行時的 heap 大小變化：

<figure><img src="https://developer.android.com/static/blog/assets/05_Suboptimal_Gc_Game_120d17bf56_Z1bzFb.webp" alt="Line chart of heap usage over 60 seconds for four simulated apps under utilization-based triggering (average unreclaimed memory 58.00 MB, average garbage collection CPU 0.0779 cores). The solid blue line (small heap, high allocation rate) collects frequently with little unreclaimed memory, while the dashed pink line (large heap, low allocation rate) accumulates substantial unreclaimed memory without collecting." loading="lazy" decoding="async" style="width:100%;height:auto;border-radius:8px;" /><figcaption>圖 3：四個模擬 app 在使用率導向觸發下 60 秒的 heap 用量變化（平均未回收記憶體 58.00 MB、平均 GC CPU 0.0779 核）。實心藍線（小 heap、高配置率）頻繁回收卻只省一點點空間，虛線粉線（大 heap、低配置率）卻長期累積大量未回收垃圾。（圖片來源：Android Developers' Blog）</figcaption></figure>

這四個被模擬的 app 各自搭配小／大穩態存活 heap 與低／高穩態配置率。實心藍線代表「小存活 heap、高配置率」的 app，它花大量時間做回收，卻只維持很小一塊未回收記憶體；虛線粉線代表「大存活 heap、低配置率」的 app，幾乎沒花什麼時間回收，卻長期抱著一大堆未回收垃圾。這兩個行程裡垃圾回收的投資報酬率落差非常大。

既然兩個行程搶的是同一份資源，為什麼要花這麼大力氣把其中一個壓得超緊，卻放任另一個塞滿垃圾？這種報酬率不一致很沒效率：把一部分回收力氣從「小而快配置」的行程挪去「大而慢配置」的行程，其實能用更少的總工作量省下更多記憶體。

以下圖表呈現相同四個 app 與完全相同的配置模式，但在跨行程重新平衡回收力度後的結果：

<figure><img src="https://developer.android.com/static/blog/assets/06_Optimal_Gc_Game_971291a991_QJVCV.webp" alt="Line chart of the same four simulated apps over 60 seconds with rebalanced collection effort (average unreclaimed memory 50.98 MB, average garbage collection CPU 0.0332 cores). In this model, shifting collection frequency from the solid blue line to the dashed pink line reduces both average unreclaimed memory and collection CPU usage." loading="lazy" decoding="async" style="width:100%;height:auto;border-radius:8px;" /><figcaption>圖 4：同一組模擬 app 在重新平衡回收力度後的 60 秒變化（平均未回收記憶體降至 50.98 MB、平均 GC CPU 降至 0.0332 核）。（圖片來源：Android Developers' Blog）</figcaption></figure>

在這個情境裡，回收資源從低報酬率 app 移往高報酬率 app。在這個假設模型中，重新平衡後四個 app 合計的平均未回收記憶體減少了約 12%（從 58.00 降到 50.98），同時花在垃圾回收上的模擬 CPU 時間還不到原本的一半（從 0.0779 降到 0.0332）。

使用率導向觸發之所以受困在這種低效率裡，是因為它完全沒有機制把 app 的配置率納入考量。在 Android 這種多個受 GC 管理行程共同競爭 CPU 與記憶體資源的平台上，把垃圾回收目標從「每配置一位元組固定成本」改為「整機資源效率」才合理。

#### 閒置 app 裡的垃圾回收

如果一個 app 爆發式配置了一波記憶體，然後剛好停在 target footprint 下方一點點不再配置，它就可能長期霸佔那些不可達物件。這在背景服務裡很常見——偶爾處理一個請求後就回去發呆。垃圾回收器可能要等到下一次請求又配出足夠多物件、把 heap 頂過 target footprint，才會把上一次請求的暫存記憶體清掉。

有些 app 曾試圖用定期手動觸發回收來繞過這個問題。遺憾的是，跟 ART 自動執行的併發回收不同，手動觸發的回收是昂貴的完整壓縮回收，反而可能嚴重傷害效能。

#### 首次回收的特殊處理

使用率導向觸發有一顆專門的旋鈕 `heapstartsize`，用來指定 app 啟動時第一次回收的 target footprint。如果你真的去挑 `heapstartsize`，馬上會撞上兩難：

- `heapstartsize` 設太小：app 啟動當下就很容易觸發回收，體驗並不理想。
- `heapstartsize` 設太大：啟動時配置量低於 `heapstartsize` 就進入待機的 app，會卡住一堆不可達物件在 heap 裡。

實務上，你挑的任何 `heapstartsize` 數值，對啟動期來說往往嫌太小，對啟動後就閒置的 app 來說又嫌太大。

為了繞開這個死結，ART 導入了針對首次回收的特殊處理規則：

- 初始回收會在 heap 大小達到初始 target footprint 的 75% 時觸發。
- app 啟動前 2 秒，target footprint 設為完整的 `growth_limit`。
- 接下來的 8 秒內，target footprint 降為 `growth_limit` 的 25%。
- 在那之後，target footprint 才降回 `heapstartsize`。
- 接著在 8 到 28 秒之間某個時間點，即使 app 已停止配置，系統也會強制觸發一次回收。

<figure><img src="https://developer.android.com/static/blog/assets/07_Initial_Gc_Case_370065f1d1_Z2sR1Um.webp" alt="Stepped line graph of target footprint over time at app startup, starting at growth_limit, dropping to growth_limit / 4 at 2 seconds, and dropping to heapstartsize at 10 seconds." loading="lazy" decoding="async" style="width:100%;height:auto;border-radius:8px;" /><figcaption>圖 5：app 啟動時 target footprint 隨時間階梯式下降：前 2 秒為 <code>growth_limit</code>，2 秒時降為 <code>growth_limit / 4</code>，10 秒時降回 <code>heapstartsize</code>。（圖片來源：Android Developers' Blog）</figcaption></figure>

這套做法同時兼顧啟動期的兩個好處：剛啟動時有足夠空間配置而不會立刻卡在回收上，進入待機後也還是會把垃圾清掉。

這種首次回收的觸發方式，對「時間」的依賴其實遠大於對目標使用率的依賴，而且效果明確。事實上，讓 target footprint 隨時間衰減的做法，價值遠不只在第一次回收——這就把我們帶進了時間導向的垃圾回收觸發策略。

> **Boochlin 譯註三：Android 17 `r2` 還沒拿掉冷啟動特例**
>
> 這點我自己覺得蠻容易讀岔的。
>
> Android 18 的目標的確是不用再靠 `heapstartsize` 搞特例，但截至目前看的 AOSP `android-17.0.0_r2`，process fork 完在首次 GC 跑完之前，還是會先塞一顆 `ReduceTargetFootprintTask` 退回 `heapstartsize`。
>
> 收完第一輪，才會真正切進 time-based 排程。
>
> 如果你現在就拿跑 Android 17 的 Pixel 實機測冷啟動曲線，看到前幾秒長得跟公式不太一樣，先別急著以為自己看錯 trace。

## 時間導向垃圾回收觸發（Time-based triggering）

時間導向垃圾回收觸發的核心原則，在於平衡「垃圾回收佔用 CPU 時間的比例」與「不可達物件佔用整機記憶體的比例」。回收佔用 CPU 時間的比例，同時取決於單次回收要跑多久 CPU 時間，以及距離上一次回收過了多久。

距離上次回收越久，回收佔用 CPU 時間的比例就越小，app 在觸發下次回收前被允許用來存放不可達物件的記憶體比例也會跟著越小。反映到畫面上，就是 target footprint 會隨著距離上次回收的時間推移而衰減。下圖比較了兩種策略的 target footprint 行為差異：

<figure><img src="https://developer.android.com/static/blog/assets/08_Target_Footprint_Comparison_87b1edd9cb_YPlmn.webp" alt="Graph comparing a flat dashed gray target footprint for utilization-based triggering with a decaying dashed blue target footprint for time-based triggering alongside a solid green heap size line across a collection window." loading="lazy" decoding="async" style="width:100%;height:auto;border-radius:8px;" /><figcaption>圖 6：使用率導向觸發的橫向虛線（灰色）與時間導向觸發的衰減虛線（藍色）target footprint 比較，實心綠線代表實際 heap 大小。（圖片來源：Android Developers' Blog）</figcaption></figure>

因此帶來以下結果：

- 除了 `heapsize` 與 `heapgrowthlimit` 之外，時間導向觸發不再需要其他調校旋鈕。它會自動平衡回收 CPU 時間比例與不可達物件記憶體比例。
- 垃圾回收器的 bug 修正與最佳化會改變單次回收耗時，時間導向觸發在平衡 CPU 與記憶體時會自動把這些變化納入計算。
- 新裝置上市時不需要再重新調整旋鈕，因為機制會自動適應更快的 CPU（縮短回收時間）與更大的總記憶體容量。
- 提升 ART 回收效能或降低 app 的 allocation churn，都會以平衡的方式同時改善回收 CPU 成本與記憶體用量。
- 各個 app 之間的回收開銷與記憶體用量平衡維持一致，充分受惠於 [*Optimal heap limits for reducing browser memory use*](https://dl.acm.org/doi/10.1145/3563323) 推導出的平方根 heap 上限法則。
- 爆發式配置後進入閒置的 app，最終會在 target footprint 衰減到撞上當前 heap 大小時自動觸發回收。
- 不再需要為了避免啟動期過度回收，而保留首次回收的特殊處理規則。

#### 平衡公式怎麼算（The balancing act）

想像一個存活 heap 大小固定、且以穩定速率持續配置的 app，它隨時間變化的 heap 曲線如下：

<figure><img src="https://developer.android.com/static/blog/assets/09_Balancing_Act_c88f708dab_jNHLB.webp" alt="Sawtooth graph of heap size cycling between live and max across four collections under steady allocation, highlighting one shaded blue triangular region of potentially unreachable objects, the collection CPU time fraction X% along the time axis, and the unreachable memory fraction Y% of 8 GB device memory." loading="lazy" decoding="async" style="width:100%;height:auto;border-radius:8px;" /><figcaption>圖 7：穩定配置速率下的鋸齒狀 heap 曲線，藍色陰影三角形代表兩次回收間可能已不可達的物件面積，橫軸標示 GC CPU 時間比例 <em>X%</em>，縱軸標示佔 8 GB 裝置記憶體比例 <em>Y%</em>。（圖片來源：Android Developers' Blog）</figcaption></figure>

垃圾回收佔用 CPU 時間的比例，等於單次回收耗時除以兩次回收間隔時間。例如，如果一次回收花掉約 200 ms CPU 時間，且每 30 秒跑一次，相當於每秒耗掉約 6.7 ms 的回收 CPU，也就是單顆 CPU 時間的 *X* = 0.67%。

可能已不可達物件所佔的記憶體用量，則是圖上 max heap 與 live heap 之間的差額。它佔整機記憶體的比例，就是這個差額除以裝置總記憶體。例如，如果 max heap 是 160 MB、live heap 是 100 MB，那麼就有 60 MB 可能已不可達的物件。以一台 8 GB 裝置為例，它佔整機總記憶體的比例就是 60 MB / 8 GB，即 *Y* = 0.73%。

時間導向觸發平衡 CPU 與記憶體的方式，是選在「每秒 GC CPU 成本佔單顆 CPU 比例」等於「不可達記憶體成本佔整機記憶體比例」的那一刻開收。在上面的例子裡，0.67% 的 CPU 時間略小於 0.73% 的裝置記憶體，因此新制會稍微早一點觸發回收，多花一點點 CPU、少吃一點記憶體，直到兩者在約 0.7% CPU 與 0.7% 裝置記憶體取得平衡。

在實作上，時間導向觸發是透過對「可能不可達物件隨時間累積的面積」設定一個固定門檻值（threshold）來判斷何時開收。上面那張圖裡，其中一段回收間隔內的三角形區域已經塗成藍色標示。

三角形面積就是底乘高除以二：

```text
threshold = 0.5 × time_since_gc × bytes_allocated_since_gc
```

平衡 GC CPU 與記憶體的等式條件是：

```text
cpu_cost_of_gc / time_since_gc = bytes_allocated_since_gc / total_device_memory
```

整理兩條方程式後，就能解出所需的門檻值：

```text
threshold = 0.5 × cpu_cost_of_gc × total_device_memory
```

一旦曲線下的面積（門檻進度，threshold progress）達到算出來的門檻值，下一次回收就會立即觸發。

這個三角形的形狀取決於 app 的配置速率。把多個面積都等於該門檻值的三角形畫在一起，頂點連起來就是時間導向觸發那條隨時間衰減的 target footprint 曲線。

<figure><img src="https://developer.android.com/static/blog/assets/10_Target_Footprint_Decay_4fb5773bb2_ZVOA72.webp" alt="Graph plotting three equal-area dashed right triangles for different allocation rates after a collection, whose peaks trace the decaying solid blue target footprint curve." loading="lazy" decoding="async" style="width:100%;height:auto;border-radius:8px;" /><figcaption>圖 8：三種不同配置速率下畫出的等面積虛線直角三角形，其頂點軌跡正好描繪出藍色實線的衰減 target footprint 曲線。（圖片來源：Android Developers' Blog）</figcaption></figure>

> **Boochlin 譯註四：面積三角形跟分母 `total_device_memory` 盲區**
>
> 這組公式用起來很爽，但有兩個前提別忘記。
>
> 固定速率配置的時候，兩次 GC 之間是三角形，所以會有那個 `0.5`；但如果是短爆發配完一包就停手待機，面積改按矩形平推，沒有 `0.5`，純待機等待時間就是門檻直接除以未回收大小。
>
> 另外分母也不是你想的那麼即時。
>
> `TimeBasedGcTrigger::GetTotalMemoryKb()` 用 `sysconf(_SC_PHYS_PAGES)` 抓的是開機靜態總頁數，根本不知道執行期被 ION 或 DMA-BUF 鎖死多少 ram，所以在 2GB 雙鏡頭裝置上這個分母會整個失真，我自己後來是另外靠 AOSP 非公開系統屬性 `dalvik.vm.heap-memory-gc-cost-factor` 才把它硬拉回來。

#### 純時間觸發與門檻檢查任務（Threshold check tasks）

在使用率導向觸發下，target footprint 只會在配置物件時被突破，這代表「是否該觸發回收」的檢查可以直接掛在配置路徑裡。

時間導向觸發同樣會在配置時檢查，但它也能**單純因為時間流逝**而觸發回收。為了支援這種純時間觸發情境，ART 沿用了既有的 heap 任務排程架構：假設 app 接下來不再配置任何東西，它會事先排好一個任務，在預計該觸發回收的時刻執行。

問題在於，只要中間又冒出任何新配置，這個任務就需要往前重新排程到稍早一點的時間點。這麼做成本很高，因為重排任務需要取得鎖（lock）。幸好，只要故意把檢查任務排得比實際需要「更早一點」，就能避開這個額外開銷——只要任務醒來前沒有爆量配置，就不必重排它。等任務真正跑起來時，如果發現這段期間完全沒有新配置，它就把自己精準重排到「純靠時間流逝就該觸發」的時刻；如果有新配置，就往預計下次回收的時刻再靠攏一點。

這個任務就叫做**門檻檢查任務（threshold check task）**。只要在 Perfetto trace 打開 `dalvik` tag，就能在 `HeapTaskDaemon` 執行緒上看到它。例如：

<figure><img src="https://developer.android.com/static/blog/assets/11_Threshold_Tasks_4b407db491_Z2oHPGw.webp" alt="Perfetto trace of system_server over 26.9 seconds highlighting six TimebasedGcThresholdCheck slices on the HeapTaskDaemon thread scheduled at progressively shorter intervals until a collection runs and lowers Heap size (KB)." loading="lazy" decoding="async" style="width:100%;height:auto;border-radius:8px;" /><figcaption>圖 9：<code>system_server</code> 26.9 秒內的 Perfetto trace，可看到 <code>HeapTaskDaemon</code> 執行緒上六個間隔漸短的 <code>TimebasedGcThresholdCheck</code> 切片，直到觸發回收壓低 <code>Heap size (KB)</code>。（圖片來源：Android Developers' Blog）</figcaption></figure>

#### 分代垃圾回收（Generational garbage collection）

ART 支援分代垃圾回收。它可以選擇執行掃描整座 heap 的完整回收（full collection），或是只掃描 heap 一部分的年輕代回收（young collection）——後者假設上一次回收後存活下來的物件在下次回收時多半仍可達。年輕代回收通常比完整回收快得多，但也可能釋放不出完整回收那麼多記憶體。

決定下次要跑完整回收還是年輕代回收的啟發式策略（heuristics），同樣取決於垃圾回收觸發機制。時間導向觸發採用以下高階規則：

- 每次完整回收後的下一次回收，預設走年輕代回收。
- 其餘情況下，誰的預期回收吞吐量（collection throughput）比較高，就選哪一種。
- ART 會等到「已選定的回收類型所對應的面積」達到門檻值時，才觸發下一次回收。

完整回收預期能清掉「距離上次完整回收以來所配置的位元組數」，但耗時較長；年輕代回收預期能清掉「距離上次回收以來所配置的位元組數」，且耗時較短。回收吞吐量就是「回收位元組量」與「回收耗時」的比值。若把預期吞吐量相對於「距離上次回收已配置的位元組數」畫成曲線，會發現配置量少時偏向完整回收，配置量多時偏向年輕代回收：

<figure><img src="https://developer.android.com/static/blog/assets/12_Generational_Collection_Throughput_ace41f3733_1qMSnt.webp" alt="Line graph plotting predicted collection throughput (MB/s) against bytes allocated since the previous collection (MB) for solid blue young collections versus dashed pink full collections, with a vertical dotted intersection line separating the Prefer full region from Prefer young." loading="lazy" decoding="async" style="width:100%;height:auto;border-radius:8px;" /><figcaption>圖 10：年輕代回收（藍色實線）與完整回收（粉色虛線）預期吞吐量（MB/s）對照「距上次回收已配置位元組數（MB）」，垂直虛線交會點分隔了「偏好 full」與「偏好 young」區間。（圖片來源：Android Developers' Blog）</figcaption></figure>

以下圖表展示決定何時觸發年輕代回收或完整回收時，所比較的那兩塊對應面積：

<figure><img src="https://developer.android.com/static/blog/assets/13_Generational_Threshold_Progress_57d0782ae6_ZuFXLE.webp" alt="Sawtooth heap size graph showing the last full collection and last collection, followed by a dashed blue triangle representing young threshold progress nested inside a solid pink trapezoid representing full threshold progress." loading="lazy" decoding="async" style="width:100%;height:auto;border-radius:8px;" /><figcaption>圖 11：年輕代門檻進度（藍色虛線三角形）嵌套在完整回收門檻進度（粉色實線梯形）之內。（圖片來源：Android Developers' Blog）</figcaption></figure>

藍色虛線三角形是年輕代回收的判斷面積；粉色實線梯形則是完整回收的判斷面積。完整回收的面積永遠大於年輕代回收，但這並不代表每次都會跑完整回收。當距離上次回收已配置的位元組數跨過「年輕代比完整回收更划算」的交叉點時，runtime 就會改看年輕代門檻進度的面積來決定最佳觸發時機。換句話說，就算完整回收的進度面積早就超過門檻，runtime 也可能寧願多等一下、跑一次更有效率的年輕代回收，而不是現在就跑比較不划算的完整回收。

實務上，只要年輕代回收夠快且能清掉大部分不可達物件，這套策略多半會傾向觸發年輕代回收；一旦年輕代回收壓不住 heap 大小，就會切回完整回收。

#### 針對 native 配置的垃圾回收

heap 上的物件實際擁有某塊 native 配置的所有權（必須等該物件被回收才能釋放對應 native 記憶體），這在 Android 上並不少見。ART 在 [`art/runtime/native_gc_triggering.md`](https://android.googlesource.com/platform/art/+/refs/tags/android-17.0.0_r1/runtime/native_gc_triggering.md) 描述了一套機制，能把這些由物件持有的 native 配置記憶體成本納入考量，確保它們及時被回收。

過去針對 native 配置的觸發啟發式規則，是建立在使用率導向的 target footprint 計算與調校旋鈕上。當時間導向觸發啟用時，ART 會改用一組新規則，讓 native 配置的回收觸發行為與託管 heap 物件保持一致。

在時間導向觸發下，ART 會分別監控 managed heap 與 native heap 的門檻進度。當 ART 收到相關 native 配置的通知時，如果 managed 與 native 兩條門檻進度的總和超過計算出的門檻值，就會觸發回收。**Native 門檻進度只有在 ART 明確收到相關 native 配置通知時才會納入計算**；當回收是由一般 Java 物件配置或單純時間流逝所觸發時，native 門檻進度並不會計入判斷條件。

這樣對齊 managed 與 native 兩邊的觸發策略，還有另一個重要好處：**native 配置也能吃得到分代垃圾回收**。以前因 native 配置而觸發回收時，ART 一律執行完整回收；現在搭配時間導向觸發，ART 可以套用上一節提到的相同分代策略，在適當時機改跑年輕代回收。對於經常因為 native 配置觸發回收的行程來說，這能大幅降低整體垃圾回收開銷，同時不會在記憶體用量上付出太大代價。

> **Boochlin 譯註五：Native 回收不是純靠時間就會醒**
>
> 這段我覺得對做相機跟 JNI 的人最關鍵。
>
> 新制把 managed 跟 native 拆成兩條進度追蹤，但 ART **只有明確收到 native allocation 通知（`kGcCauseForNativeAlloc`／`RegisterNativeAllocation`）的時候**，才會把兩條加總起來判斷要不要開收。
>
> 也就是說，只要 C++ 層走 `mmap` 或 ION 卻忘了註冊，或是 app 已經進入待機完全沒有新通知進來，那塊 native buffer 就永遠不會自己靠時間醒來被掃掉。
>
> 別指望 GC。
>
> 該 `release()` 跟 `close()` 的還是得自己管，擦屁股這種事交給它早晚炸掉。

## 結語

時間導向垃圾回收觸發機制透過把「時間」納入下次回收決策，協助解決了使用率導向策略存在已久的種種難題。這項轉換簡化了裝置製造商的調校工作，讓 Android 生態系朝向跨裝置行為更一致的方向前進，也能靠著減少對容易過時旋鈕的依賴，讓裝置隨時間推移依然維持穩定效能。

現在你已經了解時間導向觸發的運作原理，可以考慮替自己的 app 採取以下步驟：使用 [Perfetto](https://perfetto.dev/docs/data-sources/native-heap-profiler#art-allocation-profiling) 找出並減少 allocation churn，盤點 code 裡有沒有手動呼叫 `System.gc()` 或 `Runtime.gc()`，並確認沒有依賴 `Runtime.totalMemory()` 或 `Runtime.freeMemory()` 來預測垃圾回收行為。做好這些事情，能讓你的 app 與 ART 協作而不是互相拉扯——無論目標裝置是否已啟用時間導向觸發，都能支援整機高效率的 CPU 與記憶體使用。

---

*原標籤（Android Developers' Blog）：`#Performance`、`#Memory`｜作者：[Richard Uhler](https://developer.android.com/blog/authors/richard-uhler)（Staff Software Engineer, Android）｜發佈日期：2026-12-17*

---

## 附錄：Boochlin 互動模擬實驗室（自己拉滑桿看波形）

下面是我另外補的模擬器，不是原文內容。

不想只盯著上面那五段 pseudocode 跟算式的話，直接拉裡面的 RAM、DMA 跟配置速率 R，就能同時看鋸齒波、CPU% 跟 Memory PSI 怎麼變。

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

> **原文出處與三部曲導覽**：本文完整翻譯自 Android Developers' Blog [《How it works: time-based garbage collection triggering》](https://developer.android.com/blog/posts/time-based-garbage-collection-triggering)（作者：Richard Uhler，2026-12-17），正文忠實還原原架構與圖影，譯者導讀與 5 則實戰譯註以獨立區塊隔開。｜延伸閱讀：[上篇：AOSP 17 r2 原始碼 (#1736)](https://boochlin.com/?p=1736)｜[中篇：App／JNI 遷移排雷 (#1743)](https://boochlin.com/?p=1743)｜[下篇：2GB 門禁機系統重調 (#1770)](https://boochlin.com/?p=1770)
