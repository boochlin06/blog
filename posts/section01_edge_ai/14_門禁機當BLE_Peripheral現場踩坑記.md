# Android 爛裝置想跑人臉辨識14 – 門禁機當 BLE Peripheral 的現場踩坑記

> 原文網址：https://boochlin.com/?p=1118
> 發布日期：2026-09-02
> 文章編號：1118

---

之前在工控現場有一台型號叫 Mkspure 的門禁機，機器本身完全沒有螢幕也沒鍵盤或實體按鍵，整台又用金屬支架鎖在兩公尺高的立柱上，只要工廠改 Wi-Fi 密碼或是現場要換固定 IP，不可能每次都叫維護人員扛鋁梯爬上去拆殼接序列埠 debug，所以最後乾脆讓門禁機自己當 BLE Peripheral(也就是 GATT Server)，讓現場人員拿手機開藍牙連上來配網。

這篇順手翻一下當時寫的 `BleService.java` 跟 `BleUtils.java`，把現場踩到的幾個硬體限制跟後來改版補洞的地方記一下。

## 整個配網交握怎麼跑

手機跟門禁機的配網流程拆成三段，先讀裝置識別碼，再寫網路參數，最後輪詢連線狀態確認有沒有通：

![現場配網時序與角色定義架構圖](../../assets/images/ble_provisioning_sequence_diagram_1788359237209.jpg)

```mermaid
sequenceDiagram
    autonumber
    participant M as 手機端 App (Central)
    participant D as 門禁機 (Peripheral / GATT Server)
    participant S as 雲端管理後台

    Note over D: 開機常駐發射主廣播 (31B 內)
    D-->>M: 主廣播 ADV_IND (裝置名稱-短序號, TxPower)
    M->>D: 主動掃描 SCAN_REQ
    D-->>M: 掃描回應 SCAN_RSP (128-bit 專屬 Service UUID)
    
    Note over M,D: 建立連線 (固定 20-Byte 預設基線)
    M->>D: CONNECT_REQ 建立連線並 Discover Services

    rect rgb(240, 245, 255)
    Note over M,D: 階段一：讀裝置 ID (定長分片特徵值)
    M->>D: Read CHAR_READ_DEVICE_ID_CHUNK_NUM
    D-->>M: 回傳總片數 (0x04)
    M->>D: 依序 Read CHUNK_0 ~ CHUNK_3
    D-->>M: 回傳各片 20-Byte 序號資料
    end

    rect rgb(245, 255, 245)
    Note over M,D: 階段二：寫入網路配置 (Wi-Fi 或 乙太網路靜態 IP)
    alt Wi-Fi 配網情境
        M->>D: Write SSID 分包 [Index, TotalLen, Payload]
        D-->>M: GATT ACK
        M->>D: Write 密碼分包 [Index, TotalLen, Payload]
        D-->>M: GATT ACK
        M->>D: Write 後台網址分包 [Index, TotalLen, Payload]
        D-->>M: GATT ACK
        M->>D: 發送 Commit 交易指令 (Transaction Commit)
        D-->>M: 驗證欄位完整性，回傳 ACK 並非同步啟動連線
    else 乙太網路固定 IP 情境
        M->>D: 依序寫入 7-Byte 定長幀 (0x01=IP ~ 0x04=DNS1)
        D-->>M: GATT ACK
        M->>D: 寫入 0x05 (DNS2) 並發送 Commit 指令
        D-->>M: GATT ACK，原子化生效配置並重啟網路卡
    end
    end

    rect rgb(255, 250, 240)
    Note over M,D: 階段三：主動輪詢與狀態完整確認
    loop 手機端每秒發一次 Read 特徵值
        M->>D: Read CHAR_READ_NOTIFY_SERVER_CONNECTED
        D-->>M: 回傳 6-Byte [Status: 0x02(連線中), IPVer: 0x04, IP: 0.0.0.0]
    end
    D->>S: 網路連通，WebSocket 交握成功 (Status 變 0x01)
    M->>D: Read CHAR_READ_NOTIFY_SERVER_CONNECTED
    D-->>M: 回傳 6-Byte [Status: 0x01(已連線), IPVer: 0x04, IP: 192.168.1.100]
    Note over M: 手機 UI 亮綠燈，配網成功
    M->>D: 主動發起 DISCONNECT 斷開藍牙
    end
    Note over D: 門禁機回到被動廣播，常駐待命
```

流程其實就長這樣。

## 廣播層：31-Byte 上限與名稱裁剪

標準 BLE Legacy 廣播封包的淨載上限就只有 31 Bytes，扣掉 Flags 佔掉 3 Bytes(長度 1B + 類型 1B + 資料 1B)、Tx Power 佔 3 Bytes、Local Name 標頭再扣 2 Bytes，留給裝置名稱跟廣播資料的空間少得可憐，門禁機出廠序號前面又自帶 4 碼廠商識別前綴(像 `PROD12345678`)，我一開始沒想太多直接把完整型號連序號塞進名稱，再加上 16 Bytes 的 128-bit Service UUID，結果一開機 `mBluetoothLeAdvertiser.startAdvertising()` 就噴 `ADVERTISE_FAILED_DATA_TOO_LARGE`(錯誤碼 1)。

現場救火那版直接走雙層廣播拆分，主廣播 `ADV_IND` 只放切掉前綴的短機號跟發射功率，壓在 31 Bytes 內常駐廣播；長達 16 Bytes 的 128-bit Service UUID 丟去第二層掃描回應 `SCAN_RSP`，等手機送主動掃描 `SCAN_REQ` 再回：

```java
// File: BleService.java (行 156-158)
// 裁掉固定 4 碼廠商前綴，確保壓在 31-Byte 限制內
uniqueSerial = DeviceCodeUtils.getSerialNum().substring(4);
bluetoothAdapter.setName(deviceName + "-" + uniqueSerial);
```

原型階段這樣確實馬上能動。

不過後來冷靜想一下，直接寫死 `substring(4)` 其實是在賭序號格式永遠固定、而且裡面全是純 ASCII，問題是 BLE 廣播長度算的是 UTF-8 bytes，根本不管 Java 字元數，要上商用量產又怕遇到奇怪 OEM 藍牙晶片或異常序號炸掉，比較穩的做法還是照 CodePoint 算 UTF-8 位元組預算來切：

```java
private static final int LEGACY_ADV_MAX_BYTES = 31;
private static final int FLAGS_AD_BYTES = 3;
private static final int LOCAL_NAME_OVERHEAD = 2;

static String buildSafeAdvertisedName(String deviceName, String serialSuffix, int reservedBytes) {
    String desired = deviceName + "-" + serialSuffix;
    // 精確扣除廣播 Flags 與標頭開銷，計算剩餘的位元組預算
    int nameBudget = LEGACY_ADV_MAX_BYTES - reservedBytes - LOCAL_NAME_OVERHEAD;
    if (nameBudget <= 0) return deviceName;

    StringBuilder sb = new StringBuilder();
    int used = 0;
    for (int i = 0; i < desired.length(); ) {
        int cp = desired.codePointAt(i);
        int charBytes = new String(Character.toChars(cp)).getBytes(StandardCharsets.UTF_8).length;
        if (used + charBytes > nameBudget) break;
        sb.appendCodePoint(cp);
        used += charBytes;
        i += Character.charCount(cp);
    }
    return sb.toString();
}
```

多寫這十幾行至少不會在奇怪字元上面直接 crash。

## 傳輸層：卡在 20-Byte 底下拆三種資料流

BLE 預設的 ATT MTU 單包淨載就 20 Bytes(懶得去踩各家手機 MTU 協商相容性的坑，直接壓在 20 Bytes 基線最省事)，但配網還是得傳 64 碼裝置識別碼、Wi-Fi 帳密跟乙太網路 IP 參數，所以我那時候照資料特性拆了三種傳法：

![BLE 三大二進制通訊封包佈局圖](../../assets/images/ble_binary_packet_layouts_1788423952069.jpg)

第一種是讀 Device ID。裝置 ID 是 64 碼的 AES 加密晶片識別碼，一包一定塞不下，我的做法是在 GATT service 裡面動態註冊 4 個 20-Byte 的分片特徵值(`CHUNK_0` 到 `CHUNK_3`)，手機先讀 `CHAR_READ_DEVICE_ID_CHUNK_NUM` 拿總片數(`0x04`)，再依序讀 4 次自己拼起來，裝置端讀取 callback 直接拿 UUID 最後一個字元算偏移：

```java
// File: BleService.java (行 286-291)
// 64 碼序號拆 4 片特徵值，依 UUID 末碼字元計算資料偏移
char[] uuid = characteristic.getUuid().toString().toCharArray();
int shift = 20 * (uuid[uuid.length - 1] - '0');
mBluetoothGattServer.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0,
    Arrays.copyOfRange(DeviceCodeUtils.getCode().getBytes(StandardCharsets.UTF_8), shift, shift + 20));
```

這樣直接省掉協定堆疊裡的動態 offset 狀態維護。

第二種是寫 Wi-Fi 帳密，SSID、密碼跟後台網址長度都不固定，協定就自己定義了一個 2-Byte 標頭的滑動分包：`[Index(1B), TotalLength(1B), Payload(10B)]`，每包淨載固定 10 Bytes，加標頭總共 12 Bytes：

```java
// File: BleUtils.java (行 43-55)
// bytes[0]=Index, bytes[1]=TotalLength
int expectedLen = bytes[0] * 10;
if (expectedLen < sb.length()) {
    sb.delete(0, sb.length()); // 序號重置：手機重傳，清空緩衝區重新接收
} else if (expectedLen != sb.length()) {
    return false;              // 序號不匹配：表示掉包，拒絕拼接
}

// 截斷前 2 Bytes 標頭，只取實際 payload
String payload = new String(bytes, 2, bytes.length - 2, StandardCharsets.UTF_8);
sb.append(payload);
return bytes[1] == sb.length();  // 累積長度達到預期總長時返回 true
```

老實說這段原型 code 當初是為了圖省事兼複用 buffer 壓低 GC，用 `index * 10 == sb.length()` 檢查順序，但回頭看破綻也蠻明顯的，直接把每片 bytes 轉成 String 接起來，萬一 SSID 或密碼裡有多位元組 UTF-8 字元剛好跨包切半就會變亂碼，共用 `StringBuilder` 碰到重入也會互相污染，比較靠得住的改法是先在二進位層級用 `ByteArrayOutputStream` 驗完 `txId` 跟 `Sequence` 收齊整包，最後再一次做 UTF-8 解碼：

```java
final class FragmentAssembler {
    private final int txId;
    private final int totalBytes;
    private final ByteArrayOutputStream buffer = new ByteArrayOutputStream();
    private int nextSeq = 0;

    FragmentAssembler(int txId, int totalBytes) {
        this.txId = txId;
        this.totalBytes = totalBytes;
    }

    boolean append(int incomingTxId, int seq, byte[] payload) {
        if (incomingTxId != txId || seq != nextSeq) return false;
        if (buffer.size() + payload.length > totalBytes) return false;

        buffer.write(payload, 0, payload.length);
        nextSeq++;
        return true;
    }

    String finishUtf8() throws CharacterCodingException {
        return StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(buffer.toByteArray())).toString();
    }
}
```

最後一種是寫乙太網路靜態 IP。IP、子網路遮罩、預設閘道、DNS 全部都是固定 4 Bytes 的 IPv4 位址，連 Length 欄位都省了，直接定 7-Byte 定長幀 `[Type(1B), Ver(1B), Key(1B), IPv4(4B)]`，手機照順序把 IP 到 DNS1 寫完，等門禁機收到最後一筆 DNS2(Key `0x05`)就當成齊全，直接呼叫系統專屬的 `EthernetManager` 重啟網卡生效：

```java
// File: BleService.java (行 424-437 節選)
case 0x05: // Key 0x05 (DNS2) 作為最後一筆配置，觸發配置生效
    staticIpConfig.dns2 = BleUtils.ipv4ToString(ipBytes);
    ethernetManager.setStaticIp(staticIpConfig); // 生效配置並重啟網路卡
    staticIpConfig = null;
    break;
```

這塊很直白，沒啥毛病。

## 狀態同步：別再用 sleep 賭時序

早期在寫 `connectToWifi` 的時候，我自己埋過一個蠻醜的時序雷。當時手機端會連續把 SSID、密碼跟後台網址丟過來，裝置端連上 Wi-Fi 之後就開個迴圈每兩秒 `Thread.sleep(2000)` 檢查一次 `serverHostDone`：

```java
// File: BleService.java (行 528-542 節選)
// Wi-Fi 交握成功後，非同步等待後台網址接收完成
int count = 0;
while (count < 10) {
    if (serverHostDone) { // 後台網址已收齊，寫入配置
        SettingServ.setSyncServerIp(sbServerHost.toString().replaceFirst("^(http[s]?://)", ""));
        serverHostDone = false;
        return;
    }
    Thread.sleep(2000);
    count++;
}
```

這段 code 其實完全在賭時間巧合(當時想說手機 1 秒內會傳完，Wi-Fi 連線加 DHCP 怎麼也要 2 到 5 秒，所以連線成功時網址通常都收齊了)，結果真碰到 Wi-Fi 晶片快取過熱點瞬間秒連，或是手機排程卡一下，門禁機就會吃到半殘設定，等滿 20 秒超時也沒回滾機制，手機端只能盯著「連線中」發呆，完全不知道到底卡在哪。

這種寫法早晚出事。

後來改量產版我就直接改成顯式 Transaction Commit 配可診斷狀態機(FSM)，手機送來的 SSID、密碼、後台網址全部先放暫存區，送齊再補一發 Commit 指令，門禁機收到 Commit 才一次校驗必填欄位、寫檔、連線，並把真實狀態碼回寫給特徵值：

```java
// 現場可診斷的狀態碼列舉
public enum ProvisionStatus {
    IDLE((byte) 0x00),
    SUCCESS((byte) 0x01),                  // 成功（Wi-Fi + 後台交握全通）
    CONNECTING((byte) 0x02),               // 網路關聯與交握中
    WIFI_AUTH_FAILED((byte) 0x03),         // 密碼錯誤
    SSID_NOT_FOUND((byte) 0x04),           // 找不到 Wi-Fi 熱點
    BACKEND_HANDSHAKE_FAILED((byte) 0x05), // 雲端後台連線或交握失敗
    INVALID_CONFIG((byte) 0x06),           // 參數校驗失敗
    NETWORK_TIMEOUT((byte) 0x07);          // DHCP 分配或連線逾時

    public final byte code;
    ProvisionStatus(byte code) { this.code = code; }
}

public void commitProvision(int transactionId) {
    ProvisionTransaction tx;
    synchronized (lock) {
        if (activeTransaction == null || activeTransaction.id != transactionId) {
            publishStatus(ProvisionStatus.INVALID_CONFIG, (byte) 0x01);
            return;
        }
        if (!activeTransaction.isComplete()) {
            publishStatus(ProvisionStatus.INVALID_CONFIG, (byte) 0x02);
            return;
        }
        tx = activeTransaction;
        activeTransaction = null; // 防止重複觸發
    }

    publishStatus(ProvisionStatus.CONNECTING, (byte) 0x00);
    executor.execute(() -> {
        try {
            // 原子化寫入配置檔
            persistProvisionConfig(tx);

            // 連線 Wi-Fi
            WifiConnectResult res = connectWifi(tx.ssid, tx.passwordBytes);
            if (res == WifiConnectResult.AUTH_FAILED) {
                publishStatus(ProvisionStatus.WIFI_AUTH_FAILED, (byte) 0);
                return;
            }

            // 驗證後台連通性
            if (!verifyBackendHandshake(tx.serverHost)) {
                publishStatus(ProvisionStatus.BACKEND_HANDSHAKE_FAILED, (byte) 0);
                return;
            }

            publishStatus(ProvisionStatus.SUCCESS, (byte) 0);
        } finally {
            Arrays.fill(tx.passwordBytes, (byte) 0); // 密碼記憶體歸零清除
        }
    });
}
```

密碼打錯直接回 `0x03`，後台連不上回 `0x05`。

現場人員看手機馬上知道要改啥。

## 最後補個量產最低資安防線

BLE 配網裡面傳的是工廠 Wi-Fi 金鑰跟雲端管理後台網址，真的不能把「人就站在門禁機旁邊」當成已經授權，我自己幫量產版劃了三條底線。

第一條是出廠預共享金鑰(PSK)搭 Challenge-Response，每台機器出廠各自帶一把專屬 PSK，手機藍牙連上來之後先由門禁機丟一組隨機 Nonce，手機拿 PSK 算完 HMAC-SHA256 丟回來驗證，沒驗過之前所有特徵值讀寫一律擋掉，省得路過的人拿手機隨便把配網覆寫掉；第二條是防重放(Anti-Replay)，所有寫入分包全綁上當次連線生成的 `Transaction ID` 跟嚴格遞增的 `Sequence`，就算有人在旁邊側錄封包，錄下來重放也沒用。

最後一條是記憶體衛生，Wi-Fi 密碼這種敏感資料全程用 `byte[]` 接，用完立刻在 `finally` 裡面 `Arrays.fill(bytes, (byte) 0)` 抹零，別轉成不可變的 Java `String` 掛在 Dalvik Heap 裡(不然哪天被人拉走一份 Heap Dump 密碼直接裸奔)。

工控 BLE 通道不用搞花俏的動態協商。

31-Byte 雙層廣播加 20-Byte 分包配主動輪詢就夠穩了。

只是該有的 Transaction Commit、狀態碼跟敏感記憶體歸零還是別省。
