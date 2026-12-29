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

> **原文出處與三部曲導覽**：本文完整翻譯自 Android Developers' Blog [《How it works: time-based garbage collection triggering》](https://developer.android.com/blog/posts/time-based-garbage-collection-triggering)（作者：Richard Uhler，2026-12-17），正文忠實還原原架構與圖影，譯者導讀與 5 則實戰譯註以獨立區塊隔開。｜延伸閱讀：[上篇：AOSP 17 r2 原始碼 (#1736)](https://boochlin.com/?p=1736)｜[中篇：App／JNI 遷移排雷 (#1743)](https://boochlin.com/?p=1743)｜[下篇：2GB 門禁機系統重調 (#1770)](https://boochlin.com/?p=1770)
