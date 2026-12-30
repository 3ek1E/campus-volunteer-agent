import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const read = (file) => readFile(new URL('../' + file, import.meta.url), 'utf8');
const [template, styles, sqliteLicense] = await Promise.all([
  read('public/index.html'), read('public/styles.css'), read('node_modules/sql.js/LICENSE'),
]);
const { outputFiles } = await build({
  entryPoints: ['src/browser.js'],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome125', 'firefox128', 'safari18'],
  loader: { '.wasm': 'binary' },
  external: ['fs', 'path', 'crypto', 'url', 'module'],
  minify: true,
  legalComments: 'inline',
  write: false,
});

const cloudSettings = `
        <details id="cloud-settings" class="cloud-settings">
          <summary>配置云模型</summary>
          <form id="cloud-config">
            <label>API 地址<input name="endpoint" type="url" value="https://api.deepseek.com" required></label>
            <label>模型名称<input name="model" value="deepseek-flash" required></label>
            <label>API Key<input name="key" type="password" placeholder="填写你自己的 API Key" autocomplete="off" required></label>
            <p>模型须支持工具调用及浏览器跨域请求。请求内容与工具结果会发送给所填服务。密钥只保留在此页面，刷新后清除。</p>
            <div class="cloud-actions">
              <button type="submit" class="primary">保存配置</button>
              <button type="button" name="disconnect" class="outline">清除配置</button>
            </div>
            <p id="cloud-status" role="status"></p>
          </form>
        </details>`;
const cloudStyles = `
.cloud-settings{padding:9px 11px;border:1px solid var(--line);border-radius:8px;margin-bottom:13px;background:#f9faf3}
.cloud-settings summary{cursor:pointer;font-size:13px;font-weight:700}
.cloud-settings form,.cloud-settings label{display:grid;gap:5px}
.cloud-settings form{padding-top:8px;gap:8px;font-size:12px}
.cloud-settings p{line-height:1.55;color:var(--muted)}
.cloud-settings input{width:100%}
.cloud-actions{display:flex;flex-wrap:wrap;gap:8px}
.browser-note{padding:0 12px 19px;text-align:center;color:var(--muted);font-size:12px}
`;
const script = outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const html = template
  .replace('<title>校园志愿服务工作台</title>', '<title>校园志愿服务工作台 · 网页版</title>')
  .replace('  <link rel="stylesheet" href="/styles.css">', () => '<style>\n' + styles + cloudStyles + '</style>')
  .replace('  <script src="/app.js" type="module"></script>', '')
  .replace('        <div id="agent-output"', () => cloudSettings + '\n        <div id="agent-output"')
  .replace('  <dialog id="manual-dialog"', '  <p id="storage-status" class="browser-note">网页文件版 · 报名记录保存在当前浏览器</p>\n  <dialog id="manual-dialog"')
  .replace('</body>', () => '<!-- sql.js license\n' + sqliteLicense.replaceAll('-->', '-- >') + '-->\n<script>\n' + script + '\n</script>\n</body>');

const destination = new URL('../docs/', import.meta.url);
await mkdir(destination, { recursive: true });
await writeFile(new URL('index.html', destination), html);
await writeFile(new URL('.nojekyll', destination), '');
console.log('已生成 docs/index.html（' + Math.round(Buffer.byteLength(html) / 1024) + ' KiB）');
