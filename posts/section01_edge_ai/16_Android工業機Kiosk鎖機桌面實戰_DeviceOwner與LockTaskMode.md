# Android 工業機與門禁機怎麼鎖成 Kiosk 桌面：Device Owner、LockTaskMode 跟工程維護後門

> 原文網址：https://boochlin.com/?p=1750
> 發布日期：2026-12-27
> 文章編號：1750

![LOCKED IN KIOSK — NO ESCAPE](../../assets/images/android_kiosk_lock_task_cover.webp)

上一篇把 Compose 寫的客製 Launcher 骨架拉出來之後，其實只能算「換掉桌布跟抽屜」。

拿去裝在商場看板、點餐機或門禁機上面，五秒鐘就破功。

使用者手往下一拉狀態列就進系統設定，手勢往上滑切去別的 app，或者重開機長按電源鍵進安全模式，你整個畫面直接消失。

以前維護舊門禁機專案就踩過類似的半套鎖機。那時候 `AndroidManifest.xml` 雖然有寫 `android:lockTaskMode="if_whitelisted"`，結果忘了加 `CATEGORY_HOME` 跟 `addPersistentPreferredActivity()`，還在 `onCreate()` 裡延遲 10 秒才去呼叫 `setLockTaskPackages()` 跟 `startLockTask()`。

更刺激的是 release build 還順手把 ADB 關掉了。

開機前 10 秒就是一個超大空窗期，隨便點兩下就能逃回原生桌面；萬一哪天維護入口壞掉，連自己的工程師都被關在門外，只能整台拆下來重刷。(真的不要跟現場機器的恢復路徑開玩笑)

要把一台 Android 工控板真的鎖成 Kiosk 專用機，我自己會把防線拆成三層：開機直接焊死桌面、把系統出口跟更新視窗一次關起來、還有留一扇離線也能驗證的安全維護後門。

![Android Industrial Kiosk Lockdown & Maintenance Hatch Pipeline](../../assets/images/android_kiosk_lockdown_pipeline.webp)

## 第一道鎖：用 Device Owner 焊死開機桌面，消滅十秒空窗期

蠻多人第一個直覺是監聽 `BOOT_COMPLETED`，開機完再丟 `startActivity()` 把自己的 app 叫起來。

以前 Android 老版本勉強能動，到了 Android 10 以後背景啟動 Activity 管很嚴，就算你用系統白名單硬拉，開機時還是會先閃一下原廠桌面，畫面看起來就很廉價。

正確做法是把你的 app 設成 Device Owner，再用 `CATEGORY_HOME` 搭配 `addPersistentPreferredActivity()` 讓系統自己把你當成唯一的開機桌面。

```xml
<!-- AndroidManifest.xml -->
<activity
    android:name=".KioskHomeActivity"
    android:exported="true"
    android:launchMode="singleTask"
    android:lockTaskMode="if_whitelisted"
    android:screenOrientation="user">
    <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.HOME" />
        <category android:name="android.intent.category.DEFAULT" />
        <category android:name="android.intent.category.LAUNCHER" />
    </intent-filter>
</activity>

<receiver
    android:name=".KioskDeviceAdminReceiver"
    android:exported="true"
    android:permission="android.permission.BIND_DEVICE_ADMIN">
    <meta-data
        android:name="android.app.device_admin"
        android:resource="@xml/device_admin_receiver" />
    <intent-filter>
        <action android:name="android.app.action.DEVICE_ADMIN_ENABLED" />
    </intent-filter>
</receiver>
```

這裡有個蠻多人照舊教學抄會多寫的東西，就是 `res/xml/device_admin_receiver.xml`。

如果是拿來做 Device Owner 的專用機，其實不需要在 `<uses-policies>` 裡塞一堆 `<force-lock />`、`<wipe-data />` 這種舊時代 Device Admin 權限，留空就能註冊：

```xml
<!-- res/xml/device_admin_receiver.xml -->
<device-admin xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-policies />
</device-admin>
```

至於怎麼把一台機器設成 Device Owner，開發板跟量產機差蠻多的。

開發階段只要確認機器裡沒有任何 Google 帳號，插線下這行指令就好：

```bash
adb shell dpm set-device-owner com.example.kiosk/.KioskDeviceAdminReceiver
```

順便講一個我自己早年差點哭出來的坑，就是 `android:testOnly="true"`。

`adb shell dpm remove-active-admin` 這個救命指令，只有 APK 帶著 `testOnly="true"` 的時候才卸得掉。

一旦你打包正式 release APK 拿掉 `testOnly`，裝上去又設成 Device Owner，之後想從電腦用 `adb` 硬拆是拆不掉的；只要 app 裡沒有留撤除入口，整台板子大概只剩恢復原廠設定這條路。(所以量產前一定得在開發機把退出流程跑完)

至於真的要出貨給客戶幾百台，當然不可能叫產線人員一台一台插線敲 `adb`。正常做法是在開機精靈（Setup Wizard）掃 QR Code、碰 NFC，或者接 Android Enterprise Zero-Touch Enrollment，不然就是直接跟板廠談好把設定包進 factory image 刷機腳本。

哪種省事就用哪種。

## 第二道鎖：LockTask、UserRestriction 與 OTA 視窗一次收齊

桌面焊死只是第一步，再來要把狀態列、多工鍵、安全模式跟隨機重開機的 OTA 更新全部收進政策裡。

以前不少人習慣單靠 `dpm.setStatusBarDisabled(admin, true)` 擋住通知欄。

但近幾版 Android（尤其 API 34 / 35）官方文件其實都建議統一交給 LockTaskMode 的 `setLockTaskFeatures()` 管理，把該關的系統 UI 一次指定清楚：

```kotlin
package com.example.kiosk

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.app.admin.SystemUpdatePolicy
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.UserManager

object KioskPolicyManager {

    fun applyLockdown(context: Context): Boolean {
        val dpm = context.getSystemService(DevicePolicyManager::class.java)
        val admin = ComponentName(context, KioskDeviceAdminReceiver::class.java)
        if (!dpm.isDeviceOwnerApp(context.packageName)) return false

        // 1. 綁定開機與 Home 鍵預設指向自己的桌面 Activity
        val homeFilter = IntentFilter(Intent.ACTION_MAIN).apply {
            addCategory(Intent.CATEGORY_HOME)
            addCategory(Intent.CATEGORY_DEFAULT)
        }
        val homeComponent = ComponentName(context, KioskHomeActivity::class.java)
        dpm.addPersistentPreferredActivity(admin, homeFilter, homeComponent)

        // 2. 放行白名單並收掉狀態列、通知與總覽鍵
        dpm.setLockTaskPackages(admin, arrayOf(context.packageName))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            // 若現場需要長按電源鍵重開機，再 OR 進 LOCK_TASK_FEATURE_GLOBAL_ACTIONS
            dpm.setLockTaskFeatures(admin, DevicePolicyManager.LOCK_TASK_FEATURE_NONE)
        }

        // 3. 關閉鎖屏，並擋掉安全模式、恢復原廠、新增帳號與外接儲存裝置
        dpm.setKeyguardDisabled(admin, true)
        dpm.addUserRestriction(admin, UserManager.DISALLOW_SAFE_BOOT)
        dpm.addUserRestriction(admin, UserManager.DISALLOW_FACTORY_RESET)
        dpm.addUserRestriction(admin, UserManager.DISALLOW_ADD_USER)
        dpm.addUserRestriction(admin, UserManager.DISALLOW_MOUNT_PHYSICAL_MEDIA)

        // 4. OTA 更新只准在凌晨 03:00–05:00（180–300 分鐘）執行
        val otaWindow = SystemUpdatePolicy.createWindowedInstallPolicy(180, 300)
        dpm.setSystemUpdatePolicy(admin, otaWindow)
        return true
    }

    fun ensureLockTask(activity: Activity) {
        val dpm = activity.getSystemService(DevicePolicyManager::class.java)
        val am = activity.getSystemService(ActivityManager::class.java)
        if (dpm.isLockTaskPermitted(activity.packageName) &&
            am.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_NONE
        ) {
            activity.startLockTask()
        }
    }

    fun releaseForMaintenance(context: Context, activity: Activity) {
        val dpm = context.getSystemService(DevicePolicyManager::class.java)
        val admin = ComponentName(context, KioskDeviceAdminReceiver::class.java)
        activity.stopLockTask()
        if (dpm.isDeviceOwnerApp(context.packageName)) {
            dpm.clearPackagePersistentPreferredActivities(admin, context.packageName)
        }
    }
}
```

這份 code 裡有幾個很容易踩歪的小細節。

第一個是 `SystemUpdatePolicy.createWindowedInstallPolicy(180, 300)`。參數單位是從午夜算起的分鐘數，所以 `180` 到 `300` 就是凌晨三點到五點；如果時間範圍填錯會丟 `IllegalArgumentException`（加設 `setFreezePeriods()` 凍結期沒符合間隔限制才會丟 `SystemUpdatePolicy.ValidationFailedException`）。另外 `applyLockdown()` 裡像 LockTask、預設桌面跟 UserRestriction 這類政策，Android 14 以後建議搭 `PolicyUpdateReceiver` 收 `onPolicySetResult` 確認有沒有真的套用上去。

第二個是 `LOCK_TASK_FEATURE_NONE`。如果現場這台機器連實體電源鍵重開機都要保留給店員操作，記得多 OR 一個 `DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS`，不然長按電源鍵沒反應，店員最後都是直接拔插頭，對 eMMC 跟資料庫都不是什麼好事。

第三個算是我個人覺得工控板最賺的隱藏福利：`dpm.setTime(admin, epochMillis)`（API 28+）。

很多門禁機跟廠內看板根本連不上外網，只接得進內網 NTP server。

以前為了校時還得去拜託系統廠給 platform signature 甚至開 root，其實拿了 Device Owner 之後，先關掉自動對時（沒關 `AUTO_TIME` 的話 `setTime()` 會直接回 `false`），再從內網抓完時間呼叫 `setTime()` 就行。

乾淨很多。(也不用碰私有 API)

至於 `DISALLOW_DEBUGGING_FEATURES` 要不要加進去，我自己比較保守。如果現場機器走封閉網路、也沒有開放 USB 維護孔，加下去當然多一層保險；只是沒必要像某些舊案一樣直接在 code 裡暴力關掉 ADB，萬一需要進場抓 log 會把自己搞死。

## 第三道防線：工程維護後門與開機防爆保命機制

鎖機做得再死，現場總有一天要改 Wi-Fi、看 log、或換內網 server IP。

最常見也最爛的做法就是「連點左上角 Logo 5 下，輸入萬用密碼 `1234`」。

很現實。

這種密碼通常撐不到三個月，整個案場的警衛、店員跟廠商全部都知道了，還不如不要設。

實務上比較穩的維護入口，我自己習慣拆成三段：

第一段是帶時間窗的隱藏手勢，例如四秒內連點角落七下，逾時就直接歸零，避免路人或清潔阿姨擦螢幕誤觸。

```kotlin
class MaintenanceTapGate(
    private val requiredTaps: Int = 7,
    private val windowMs: Long = 4_000L,
) {
    private var tapCount = 0
    private var firstTapAtMs = 0L

    fun onTap(nowMs: Long): Boolean {
        if (tapCount == 0 || nowMs - firstTapAtMs > windowMs) {
            tapCount = 1
            firstTapAtMs = nowMs
            return false
        }
        tapCount++
        return if (tapCount >= requiredTaps) {
            tapCount = 0
            firstTapAtMs = 0L
            true
        } else {
            false
        }
    }
}
```

第二段是離線也能驗的動態驗證碼。既然工控機常常沒連外網，靠後端即時簽發 OTP 行不通，乾脆用機器序號加目前時間區段（例如一小時一換）做 HMAC / TOTP 驗證，現場工程師打電話報序號回來，遠端算一組有時效的短碼給他敲進去就好，完全不用連網也不怕固定密碼外流。

第三段是「可逆解鎖」跟「永久撤權」一定要分開。

日常維護按鈕只做 `releaseForMaintenance()`，也就是 `stopLockTask()` 外加清掉 `PersistentPreferredActivity`，讓工程師能切回設定改網路或抽 log；弄完之後畫面上留一顆明顯的重鎖按鈕，按一下 `applyLockdown()` 就回到滿血鎖機狀態。

至於 `dpm.clearDeviceOwnerApp(context.packageName)` 這種不可逆指令，一定藏到另一層「出廠報廢／交機重置」流程裡，千萬別跟日常維護放同一顆按鈕。

最後提醒一件很容易漏掉的保命設計。

因為現在 `KioskHomeActivity` 就是系統唯一的 `HOME`，一旦 `onCreate()` 裡初始化相機、GPIO、讀卡機或序列埠的時候炸了一個沒接住的例外，整台機器就會卡死在無限重啟 crash loop，連維護後門都點不到。

會卡死。

硬體周邊的初始化永遠要往背景拉，失敗頂多在畫面上吐一排狀態紅字讓現場看得到；就算鏡頭掉了、讀卡機沒接好，主畫面跟隱藏維護入口也必須能正常畫出來。

板子裝在牆上之後，能讓你少跑一趟現場的，通常都是這種沒人會誇獎你的保命 code。

## 參考資料

- [Dedicated devices overview (Android Developers)](https://developer.android.com/work/dpc/dedicated-devices)
- [Lock task mode (Android Developers)](https://developer.android.com/work/dpc/dedicated-devices/lock-task-mode)
- [用 Compose 寫客製 Android Launcher 其實沒多神秘：四個設定跟幾個玩具範例常漏的坑](https://boochlin.com/?p=1746)
- [Android home screen life cycle.](https://boochlin.com/?p=75)
- [翻開以前寫的 2GB 門禁機專案做體檢：finalize() 裡寫 Thread.join()，每幀還在狂 new 6MB 陣列](https://boochlin.com/?p=1743)
