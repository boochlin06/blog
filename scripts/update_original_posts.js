const fs = require('fs');
const path = require('path');
const https = require('https');
const { marked } = require('marked');
const hljs = require('highlight.js');

// 配置 marked 代碼高亮渲染器 (Build-time Syntax Highlighting)
const renderer = new marked.Renderer();
renderer.code = function(token) {
  const code = typeof token === 'object' ? token.text : arguments[0];
  const lang = ((typeof token === 'object' ? token.lang : arguments[1]) || '').trim().toLowerCase();

  let highlighted = '';
  let finalLang = lang;

  if (lang && lang !== 'text' && lang !== 'plaintext' && hljs.getLanguage(lang)) {
    try {
      highlighted = hljs.highlight(code, { language: lang }).value;
    } catch (e) {
      highlighted = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
  } else if (!lang) {
    const auto = hljs.highlightAuto(code);
    if (auto.relevance > 7 && auto.language) {
      highlighted = auto.value;
      finalLang = auto.language;
    } else {
      highlighted = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      finalLang = 'plaintext';
    }
  } else {
    highlighted = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    finalLang = 'plaintext';
  }

  return `<pre><code class="hljs language-${finalLang}">${highlighted}</code></pre>\n`;
};
marked.use({ renderer });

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

const TARGET_POSTS = [
  {
    id: 667,
    file: 'posts/section03_kotlin/01_Thread與Coroutine理解.md',
    title: 'Thread 和 Coroutine 的現代理解：別再為 CPU 密集任務隨意 new Thread'
  },
  {
    id: 912,
    file: 'posts/section01_edge_ai/06_三路高頻影像流零拷貝.md',
    title: 'Android 爛裝置想跑人臉辨識6 – 三路高頻影像流零拷貝：單一可重用 Bitmap 鐵碗與 Zero-Allocation'
  },
  {
    id: 997,
    file: 'posts/section01_edge_ai/11_ToF_RAW12轉3D點雲.md',
    title: 'Android 爛裝置想跑人臉辨識11 – ToF RAW12 轉 3D 點雲：消滅開方延遲的 ARM NEON 向量流水線'
  },
  {
    id: 1015,
    file: 'posts/section01_edge_ai/13_為了極少用功能大改的WebRTC.md',
    title: 'Android 爛裝置想跑人臉辨識13 – 為了幾乎不會用到的功能大改特改：門禁機單進程影格分發實戰'
  },
  {
    id: 624,
    file: 'posts/section04_architecture/05_預設參數注入陷阱.md',
    title: 'Compose 預設參數陷阱：直接 new ViewModel 到底在底層犯了什麼忌諱？'
  },
  {
    id: 632,
    file: 'posts/section03_kotlin/07_gradle_kotlin_plugins.md',
    title: 'Kotlin 07 – Gradle Kotlin 外掛版本集中管理 (Kotlin 2.0+ 正式版)'
  }
];

function parseBody(rawContent) {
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
  console.log('🚀 開始覆蓋更新線上的 6 篇原始文章（保持原網址與發布日期）...\n');
  const results = [];

  for (const item of TARGET_POSTS) {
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
      console.log(`⚡ 正在覆蓋更新文章 ID: ${item.id} -> ${item.title}`);
      const res = await wpPost(`/posts/${item.id}`, {
        title: item.title,
        content: htmlContent
      });

      console.log(`   ✓ 更新成功！文章網址: ${res.link}\n`);
      results.push({
        id: item.id,
        title: item.title,
        url: res.link
      });
    } catch (err) {
      console.error(`   ❌ 更新失敗 (ID ${item.id}):`, err.message);
    }
  }

  console.log('==================================================');
  console.log('🎉 全部原始文章更新完成！');
  console.log(JSON.stringify(results, null, 2));
}

main();
