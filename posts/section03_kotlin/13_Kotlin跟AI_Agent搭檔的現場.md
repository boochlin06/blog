# Kotlin 配 AI Agent 寫案子：編譯器擋一半，剩下還是得自己看

> 原文網址：https://boochlin.com/?p=1725
> 發布日期：2026-12-27
> 文章編號：1725

![Compiler Gate — Kotlin + AI Agents Survey Cover](../../assets/images/kotlin_ai_agent_cover.webp)

這陣子看 KotlinConf 2026 前後出來那組使用數據，體感蠻寫實的。

整份統計抓了 623 個寫 Kotlin 的開發者，其中 262 個是 KotlinConf 2026 現場受訪，361 個從社群找來，超過一半寫 Kotlin 五年以上，另外還補了 27 場後續訪談。

這批人偏社群核心圈，不代表全部寫 Kotlin 的人，不過拿來對照自己平常寫 code 的節奏還蠻準的。

數字上沒懸念。

98% 的人已經在用 AI coding 工具，94% 甚至已經拿 AI agent 在跑多步驟任務，對比 JetBrains Developer Ecosystem Survey 2025 裡 Kotlin 受訪者的數據（93% 用過至少一種 AI coding 工具、81% 已經在用或打算嘗試 AI coding agent），普及速度快到有點誇張，大家主要也還是偏愛 local 端跑的工具，像 code completion、IDE 內建 agent、CLI agent 或對話視窗，遠端 cloud agent 反而少人用。

點名率最高的還是 Claude Code、Codex 跟 GitHub Copilot。

## 把 AI 當外包，自己盯著 diff 看

採用率高不稀奇，我比較在意的是大家到底怎麼跟 agent 搭檔。

在開放式回答裡面，有 30% 明確描述他們走的是 human-in-the-loop 流程：人先定義好 spec 跟任務邊界，丟給 agent 去寫，自己看過改動、跑檢查、修掉問題，再繼續下一輪。

我自己平常也差不多這樣寫。

大改動我從來不敢一個 prompt 直接叫 agent 硬上，通常都是先讓它掃完 repo 出一份計畫，我看過把範圍切小再放它一段一段動手，不然炸掉真的不好收。

甚至有一派人，打開 IDE 已經不太自己敲字了，寫 code 全丟給 CLI agent 跑，IDE 純粹拿來看 diff 跟做 code review，確認沒問題就叫它推上去開 PR 等 CI 變綠燈。

![Kotlin AI Agent Human-in-the-Loop 與驗證迴圈圖解](../../assets/images/kotlin_ai_survey_loop_diagram.webp)

## 能動不代表寫對，更不代表寫得像 Kotlin

講到 AI 吐出來的 Kotlin 品質，大家給分其實不算差，但距離「放手不管」還很遠。

寫出來大概像這樣。

63% 的人覺得通常只需要小修，18% 說大多數時候一次就對，14% 認為要大改，只有 2% 覺得常常整段寫錯。

會卡住通常不是語法問題。

最大毛病是它跟你的專案不熟，比如說架構沒對齊、沒照團隊慣例走、repo 裡明明有現成 helper 卻重寫一套，或者把商業邏輯跟新版 API 搞混，這類情況最常見。

還有一點看久了蠻煩的，就是 Kotlin 味不夠重 (老實說這點我自己 review 的時候也常皺眉)。

明明可以寫得很精簡，agent 還是很愛寫出滿滿 Java 味的寫法，一碰到 Gradle 設定、Kotlin Multiplatform、Compose、import 整理或版本遷移，出錯機率就會拉高。

這也沒什麼捷徑。

就是 spec 跟 repo context 給足，任務切細一點，別一次賭太大。

## 編譯器幫忙抓鬼，但 PR 還是得自己扛

即便毛病一堆，將近 75% 的人還是同意 Kotlin 蠻適合拿來配 AI 開發。

原因很簡單。

靜態型別跟 null safety 擺在那裡，agent 只要自己腦補一個不存在的 method、塞錯型別或漏接 null，不用等上線，build 階段就會直接被 compiler 攔下來，很多時候 agent 自己看懂編譯錯誤下一輪就順手修掉了。

不過 compiler 終究不是萬靈丹。

商業假設錯了、架構走偏了、效能或維護性埋雷，編譯器還是照樣讓你過。

所以最後大家還是乖乖自己驗：88% 的人會肉眼 review 改動，75% 會實際跑過一次，66% 會寫測試或跑測試，完全不驗證直接放行的只有 0.3%。

我自己也完全不敢跳過這步，畢竟 PR 掛誰的名字就是誰負責 (線上出 bug 的時候，可沒人在管那段是不是 AI 寫的)。

更現實的是，AI 寫得越快，工程師不一定越輕鬆。

好幾位受訪者都提到，產量衝高之後換來的是 review 不完的 PR，加上上面覺得「有 AI 應該更快吧」的交期壓力，如果測試跟自動檢查沒先墊好，反而多一堆沒人想吞的 review 債。

大概一半的人不認同「會用 AI 比懂語言本身更重要」，這點我自己也站這派。

蠻現實的。

倒是將近四分之三的人因為有 AI 幫忙打底，變得更願意去碰以前沒寫過的新語言或新技術，這點倒是不錯。

## 補齊工具鏈，讓 agent 別再瞎猜

這兩年大家抱怨的問題其實都很像：agent 看不懂專案、記錯新版 API、local 跑一次驗證太久，或是怕公司 code 外洩跟權限管不住。

Kotlin 跟 JetBrains 這邊針對這些狀況，目前已經搬出不少現成工具來接。

想讓 agent 看懂整個專案結構，不用再靠它自己一個檔案一個檔案瞎翻。

現在可以直接接 IntelliJ IDEA MCP server，讓外部 agent 直接叫 IDE 的檢查、符號跳轉跟重構功能，同時也能靠 Air Context 把整個 repo 建好索引，方便它找現成的 API、helper 跟測試。

怕它寫出過時寫法或亂編套件的話，官方有提供純文字版的 Kotlin 文件 `llms.txt`，另外還有 `klibs.io` MCP server 可以直接查 Kotlin Multiplatform 套件跟最新版本。

我自己比較有感的是 local 驗證速度這塊。

Kotlin 2.5.0 在 Ktor benchmark 上把 Gradle 編譯壓快了 5–10%，Alpha 階段的 Kotlin Toolchain 把建立、建置、執行跟測試收進單一一個 `kotlin` 指令，如果是寫桌面 UI，Compose Hot Reload 甚至能讓 agent 自己重載畫面再截圖驗收。

IDE 跟 CLI 之間也開始接起來了。

Air in JetBrains IDEs 可以把本機裝好的 agent 直接放進 IDE 裡跑，配著原本的導覽跟檢查功能逐行留筆記，寫完直接丟回給終端機裡的 agent 繼續改。

權限跟資安控管也有在補，團隊可以靠 Air Governance 限制能用的 agent、模型跟 MCP server，單兵常用的 Junie CLI 預設也會在跑大多數終端機指令、動到專案外檔案或呼叫 MCP 工具前先停下來等人類確認，至少不會一轉頭整個目錄就被改爛。

## 參考資料

- [How Kotlin developers are using AI today (JetBrains Blog)](https://blog.jetbrains.com/kotlin/2026/12/how-kotlin-developers-are-using-ai-today/)
