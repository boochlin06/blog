# 說真的 camerax 的一大價值就是，不用針對單一手機型號寫一堆 if (Build.MODEL == ...)

> 原文網址：https://boochlin.com/?p=1719
> 發布日期：2026-12-20
> 文章編號：1719

![18,000 Phones, Zero OOM — CameraX 封面](../../assets/images/smileid_camerax_cover.webp)

做銀行開戶或 SIM 卡實名註冊的人臉辨識，要求其實很簡單。

畫面要夠清楚，不能糊到連 deepfake 跟翻拍螢幕都分辨不出來，同時也不能把低階機直接弄到 OOM crash，這兩件事單獨看都不難，擺在一起就蠻討厭的，尤其非洲市場裝置生態又特別雜，SmileID 這個當地身份驗證 sdk 的目標裝置有 85% 是 android，裡面塞滿了 1GB ram 以下的入門手機、冷門區域品牌跟客製強固型 pos 終端機。

我沒辦法去要求使用者先換一支旗艦機再來開戶。

好啦，回到相機本身。

## 舊 Camera1 / Camera2 到底難搞在哪

以前靠舊的 Camera1 或直接硬啃底層 Camera2 api，要同時顧到畫質跟相容性，基本上就是一直在幫各家 OEM 擦屁股。

感測器方向每家廠商回報都不一樣，預覽轉 90 度或抓出來的臉歪一邊都是日常。低階機如果硬要指定某個 frame size，preview 偶爾還會直接被拉長或壓扁，臉都變形了，後面辨識演算法做得再準也沒救。

更煩的是記憶體。

1GB ram 甚至更小的機器，拿高解析度原始畫面進來算，沒幾幀就 OOM。

SmileID 早期也卡在這些問題上，很多時候根本沒辦法在裝置端跑即時活體偵測，只好退回去叫使用者拍一張靜態照片，再用高延遲的 REST api 傳回 server。那段時間他們的 sdk 年度採用成長一直停在 2–3x，就是接起來太麻煩，整合的人也不想多花力氣 (雖然我完全懂那種不想碰相機的心理)。

## 用 CameraX 拆成 Preview 跟 ImageAnalysis 兩條路

SmileID 後來整包重寫改上 CameraX。架構上沒啥花招，就是乖乖把畫面顯示跟演算法分析拆成兩條 bound 到同一個 `LifecycleOwner` 的 use case。

`Preview` 負責給使用者看比例正常的即時畫面，引導他把臉放進框裡。

`ImageAnalysis` 負責把影像流拉到本機端，持續跑臉部框選跟活體判斷，確認過關才把那張自拍抓出來。

重點在解析度跟背壓。

以前要自己去撈 `CameraCharacteristics` 算支援的 `Size` 清單，挑錯就等著畫面變形或爆記憶體。現在直接用 CameraX 的 `ResolutionSelector` 就省事很多。你給一個目標尺寸（例如 `Size(1200, 900)`），再搭 `AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY` 幫你守住比例，最後依裝置條件選 fallback 規則就好。

想保畫質抓 deepfake 細節，就選 `ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER`；如果是低 ram 機器優先怕爆記憶體，就換成 `FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER`。

另外背壓策略記得設成 `ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST`。

低階機 cpu 還在算上一張的時候，舊幀就先丟掉只留最新的，UI 才不會跟著卡死。

![SmileID CameraX 雙路管線與 ResolutionSelector 解析度策略圖解](../../assets/images/smileid_camerax_pipeline_diagram.webp)

```kotlin
import android.util.Log
import android.util.Size
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.lifecycle.LifecycleOwner
import java.util.concurrent.Executor

fun configureCameraX(
    cameraProvider: ProcessCameraProvider,
    lifecycleOwner: LifecycleOwner,
    surfaceProvider: Preview.SurfaceProvider,
    executor: Executor,
    onFrame: (androidx.camera.core.ImageProxy) -> Unit
) {
    val resolutionSelector = ResolutionSelector.Builder()
        .setResolutionStrategy(
            ResolutionStrategy(
                Size(1200, 900),
                // 高畫質優先；低 ram 裝置可改成 FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER
                ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
            )
        )
        .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
        .build()

    val imageAnalysis = ImageAnalysis.Builder()
        .setResolutionSelector(resolutionSelector)
        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
        .build()

    imageAnalysis.setAnalyzer(executor) { imageProxy ->
        try {
            onFrame(imageProxy)
        } finally {
            // 忘了關整個管線會直接停住，真的不要省這一行
            imageProxy.close()
        }
    }

    val preview = Preview.Builder().build().also {
        it.surfaceProvider = surfaceProvider
    }

    try {
        cameraProvider.unbindAll()
        cameraProvider.bindToLifecycle(
            lifecycleOwner,
            CameraSelector.DEFAULT_FRONT_CAMERA,
            preview,
            imageAnalysis
        )
    } catch (exc: Exception) {
        Log.e("CameraXSetup", "bindToLifecycle failed", exc)
    }
}
```

(上面 `onFrame` 那段 `try / finally` 一定要留著，開發 CameraX 最常犯的蠢事就是漏呼叫 `imageProxy.close()`，後面就整條黑掉沒半張 frame 了。)

還有一招很實際。

SmileID 拉高目標解析度後，自拍跟活體擷取像素直接提升 4x，但如果整張圖原封不動往 server 丟，非洲使用者的行動數據費會先吃不消。

他們的做法是在裝置端先把臉部區域裁切出來再壓縮上傳。

結果畫質多了 4 倍，網路傳輸大小卻跟以前一樣，零額外流量負擔。

還算划算。

## 不自己寫滿 Build.MODEL 判斷，靠啥撐住 18,000+ 機型

我自己最不想碰的 dirty job 就是針對單一手機型號寫一堆 `if (Build.MODEL == ...)` 補丁，寫十台還行，碰到一萬多台直接放棄比較快。

CameraX 比較值錢的其實不是 api 長得好看，是後面那兩層相容性工程。

第一層是 Google 的 Camera and Media Test Lab。這間實體機房 2019 年從 52 款手機起跳，2022 年擴到 150 款（覆蓋超過 7.5 億的 28 天活躍裝置），現在已經有超過 190 款實體 android 機型每天自動輪跑測試。挑機也不是只收旗艦，是按活躍用戶數跟不同 SoC 晶片廠，一路從 Android 5.1 往上配。

裡面其實蠻硬派的 (老實說一般團隊根本養不起這種實體機房)。

每款機型都關在自己的獨立控光箱裡，先把環境光這些干擾擋掉。箱內並排兩台同型號實機分別簡化前後鏡測試，裝在機械旋轉支架上切直向跟橫向。對面擺一張高解析標準測試圖卡，用來跑色彩準度、解析度、銳利度、動態範圍這些業界標準量測，圖卡上也特別放了人臉偵測用的測試元素。

剛好就打在我們這篇最在意的地方。

官方沒有把機房裡每支自動化腳本都公開出來，但我自己看，光是把 190 多款跨晶片、跨 OS 版本的實機每天對著標準圖卡翻直翻橫、同時測前後鏡與人臉偵測，很多 lib regression 就已經先在上版前被擋下來了，不會等到使用者客訴才發現。

我自己看這兩層其實是綁在一起的。

第二層是 `camera-camera2` 裡面的 quirk 機制，像是 `DeviceQuirks` 跟 `CameraQuirks`（在 `DeviceQuirksLoader.kt` 裡維護）。Google 會把手動測試、Test Lab 自動測試跟公開 Issue Tracker 收到的 bug 回報整理進去，像是有些機器調曝光會直接失敗、有些機器在特定比例會把影像翻轉，或是像 `OnePixelShiftQuirk` 處理 YUV 轉 RGB 偏掉一欄像素的狀況，CameraX 偵測到型號就會自己把 workaround 掛上去，你的 sdk code 裡不用塞滿針對特定機器的醜 patch。

靠這樣，SmileID 撐住了 18,000+ 款 android 機型，累計處理超過 1.6 億（160 million+）次身份驗證。

數字也很實際。

少了畸變、卡頓跟 OOM crash 之後，導入這個 sdk 的服務驗證通過率提升了 20%。在金融跟行動支付場景裡，20% 代表的是一大票本來該過件卻被壞相機擋掉的真實用戶。

整合難度降下來以後，sdk 採用成長也從原本的 2–3x 衝到第一年 15x，第二年 20x。

## 順帶記一下 CameraX Skill

如果你平常有在用 AI coding agent（像 Gemini 這類），現在 android 官方也有包好 CameraX Skill，直接透過 Android CLI 跑下面這行就能裝：

```bash
android skills add camerax
```

裡面收了舊 api 遷移、lifecycle 綁定、`ConcurrentCamera`、`MlKitAnalyzer`，還有 `PreviewView` 跟 `CameraXViewfinder` 的現行寫法。

省得 agent 自己腦補過期的 Camera2 舊寫法 (雖然裝完之後 `imageProxy.close()` 跟實機比例我還是會自己測過一遍啦)。

## 參考資料

- [How SmileID Scaled Identity Verification to 18,000+ Android Device Types with CameraX](https://developer.android.com/blog/posts/smileid-camerax-android-identity-verification)
- [CameraX Official Documentation](https://developer.android.com/media/camera/camerax)
- [Better Device Compatibility with CameraX](https://android-developers.googleblog.com/2022/10/better-device-compatibility-with-camerax.html)
