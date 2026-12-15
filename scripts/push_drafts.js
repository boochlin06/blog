const fs = require('fs');
const path = require('path');
const https = require('https');
const { marked } = require('marked');

const WP_BASE_URL = 'https://boochlin.com/index.php?rest_route=/wp/v2';
// Load .env if present
const fs = require('fs');
const path = require('path');
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
    const m = line.match(/^\s*([\w_]+)\s*=\s*(.*)?\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  });
}
const WP_AUTH = process.env.WP_AUTH || (process.env.WP_CREDENTIALS ? ('Basic ' + Buffer.from(process.env.WP_CREDENTIALS).toString('base64')) : null);
if (!WP_AUTH) {
  console.error('FATAL: Missing authentication! Configure WP_AUTH or WP_CREDENTIALS in .env or environment.');
  process.exit(1);
}
const ROOT_DIR = path.resolve(__dirname, '..');

const DRAFT_POSTS = [
  {
    file: 'posts/section03_kotlin/01_Thread與Coroutine理解.md',
    title: '【重構草稿】Thread 和 Coroutine 的現代理解：別再為 CPU 密集任務隨意 new Thread',
    category: 86 // modern-android
  },
  {
    file: 'posts/section01_edge_ai/06_三路高頻影像流零拷貝.md',
    title: '【重構草稿】Android 爛裝置想跑人臉辨識6 – 三路高頻影像流零拷貝：單一可重用 Bitmap 鐵碗與 Zero-Allocation',
    category: 90 // edge-ai-iot
  },
  {
    file: 'posts/section01_edge_ai/11_ToF_RAW12轉3D點雲.md',
    title: '【重構草稿】Android 爛裝置想跑人臉辨識11 – ToF RAW12 轉 3D 點雲：消滅開方延遲的 ARM NEON 向量流水線',
    category: 90 // edge-ai-iot
  },
  {
    file: 'posts/section01_edge_ai/13_為了極少用功能大改的WebRTC.md',
    title: '【重構草稿】Android 爛裝置想跑人臉辨識13 – 為了幾乎不會用到的功能大改特改：門禁機單進程影格分發實戰',
    category: 90 // edge-ai-iot
  },
  {
    file: 'posts/section04_architecture/05_預設參數注入陷阱.md',
    title: '【重構草稿】Compose 預設參數陷阱：直接 new ViewModel 到底在底層犯了什麼忌諱？',
    category: 86 // modern-android
  },
  {
    file: 'posts/section03_kotlin/07_gradle_kotlin_plugins.md',
    title: '【重構草稿】Kotlin 07 – Gradle Kotlin 外掛版本集中管理 (Kotlin 2.0+ 正式版)',
    category: 88 // engineering-tools
  }
];

function parseBody(rawContent) {
  // Remove markdown title (# Title) and top metadata lines
  const lines = rawContent.split('\n');
  let bodyLines = [];
  let pastHeader = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!pastHeader) {
      if (line.startsWith('# ') || line.startsWith('> ') || line.trim() === '---') {
        continue;
      }
      pastHeader = true;
    }
    bodyLines.push(line);
  }
  return bodyLines.join('\n').trim();
}

function wpPost(endpoint, data) {
  return new Promise((resolve, reject) => {
    const url = `${WP_BASE_URL}${endpoint}`;
    const payload = JSON.stringify(data);

    const req = https.request(url, {
      method: 'POST',
      headers: {
        'Authorization': WP_AUTH,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            resolve(body);
          }
        } else {
          reject(new Error(`HTTP ${res.statusCode}: ${body.slice(0, 300)}`));
        }
      });
    });

    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function main() {
  console.log('🚀 開始將 6 篇重構文章以「草稿 (Draft)」模式推送到 WordPress 後台...\n');
  const results = [];

  for (const item of DRAFT_POSTS) {
    const fullPath = path.join(ROOT_DIR, item.file);
    if (!fs.existsSync(fullPath)) {
      console.error(`❌ 找不到檔案: ${fullPath}`);
      continue;
    }

    const raw = fs.readFileSync(fullPath, 'utf8');

    // 機密安全審查
    if (/kms/i.test(raw) || /kuke/i.test(raw)) {
      console.error(`🚨 FATAL: 機密違規！檔案 ${item.file} 含有機密字眼，已終止發布！`);
      process.exit(1);
    }

    const bodyText = parseBody(raw);
    const htmlContent = marked.parse(bodyText);

    try {
      console.log(`📤 推送草稿: ${item.title}`);
      const res = await wpPost('/posts', {
        title: item.title,
        content: htmlContent,
        status: 'draft',
        categories: [item.category]
      });

      console.log(`   ✅ 成功！草稿 ID: ${res.id}`);
      console.log(`   🔗 後台編輯: https://boochlin.com/wp-admin/post.php?post=${res.id}&action=edit\n`);
      results.push({
        id: res.id,
        title: item.title,
        editUrl: `https://boochlin.com/wp-admin/post.php?post=${res.id}&action=edit`,
        previewUrl: `https://boochlin.com/?p=${res.id}&preview=true`
      });
    } catch (err) {
      console.error(`   ❌ 推送失敗 (${item.title}):`, err.message);
    }
  }

  console.log('==================================================');
  console.log('🎉 全部草稿推送完成！以下為後台預覽與編輯列表：');
  console.log(JSON.stringify(results, null, 2));
}

main();
