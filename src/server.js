import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BusinessError, createBusiness } from './business.js';
import { runAgent } from './agent.js';

const config = {
  ollamaUrl: process.env.OLLAMA_URL || 'http://127.0.0.1:11434',
  model: process.env.OLLAMA_MODEL || 'qwen3.5:4b',
};
const port = Number(process.env.PORT || 8787);
const dbPath = resolve(process.env.DB_PATH || 'var/volunteer.sqlite');
await mkdir(resolve(dbPath, '..'), { recursive: true });
const business = createBusiness(dbPath);
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
]);
const publicDir = new URL('../public/', import.meta.url);
let agentBusy = false;

function send(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new BusinessError('请使用 JSON 请求。');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= 8192) chunks.push(chunk);
  }
  if (size > 8192) throw new BusinessError('请求过长。');
  try {
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) return payload;
  } catch {}
  throw new BusinessError('请求内容格式有误。');
}

async function streamAgent(req, res) {
  const { text } = await readJson(req);
  if (typeof text !== 'string' || !text.trim() || text.length > 400) {
    throw new BusinessError('请输入 1 到 400 个字符。');
  }
  if (agentBusy) return send(res, 429, { error: 'Agent 正在运行，请稍候重试。' });
  agentBusy = true;
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
  res.flushHeaders();
  const emit = (event) => {
    if (!res.destroyed) res.write(JSON.stringify(event) + '\n');
  };
  try {
    const result = await runAgent({ text: text.trim(), business, config, emit, signal: abort.signal });
    emit({ type: 'done', ...result });
  } catch (error) {
    if (abort.signal.aborted) return;
    if (!(error instanceof BusinessError)) console.error(error);
    emit({ type: 'error', error: error instanceof BusinessError ? error.message : 'Agent 暂时不可用，请重试。' });
  } finally {
    agentBusy = false;
    res.end();
  }
}

async function handle(req, res) {
  const hosts = ['127.0.0.1:' + port, 'localhost:' + port];
  if (!hosts.includes(req.headers.host) || (req.headers.origin && !hosts.some((host) => req.headers.origin === 'http://' + host))) {
    return send(res, 403, { error: '请从本机应用地址访问。' });
  }
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');
  const get = req.method === 'GET';
  const post = req.method === 'POST';
  if (get && staticFiles.has(pathname)) {
    const [filename, contentType] = staticFiles.get(pathname);
    const file = await readFile(fileURLToPath(new URL(filename, publicDir)));
    res.writeHead(200, { 'Content-Type': contentType });
    return res.end(file);
  }
  if (get && pathname === '/api/config') return send(res, 200, { model: config.model });
  if (get && pathname === '/api/events') {
    return send(res, 200, business.search({
      scope: searchParams.get('scope') || 'upcoming',
      category: searchParams.get('category') || '',
      keyword: searchParams.get('keyword') || '',
      available: searchParams.get('available') === 'true',
    }));
  }
  if (get && pathname === '/api/registrations') return send(res, 200, business.registrations());
  if (get && pathname === '/api/hours') return send(res, 200, business.hours(searchParams.get('period') || 'last_week'));
  if (get && pathname === '/api/hours.csv') {
    const csv = business.exportHours(searchParams.get('period') || 'last_week');
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="volunteer-hours.csv"' });
    return res.end(csv);
  }
  if (post && pathname === '/api/registration/propose') {
    const { eventId } = await readJson(req);
    return send(res, 200, business.propose(eventId));
  }
  if (post && pathname === '/api/registration/resolve') {
    const { token, action } = await readJson(req);
    return send(res, 200, business.resolve(token, action));
  }
  if (post && pathname === '/api/agent') return streamAgent(req, res);
  send(res, 404, { error: '没有找到这个页面。' });
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    await handle(req, res);
  } catch (error) {
    if (!(error instanceof BusinessError)) console.error(error);
    if (res.headersSent) return res.end();
    send(res, error instanceof BusinessError ? 400 : 500, {
      error: error instanceof BusinessError ? error.message : '服务暂时不可用，请重试。',
    });
  }
});
server.listen(port, '127.0.0.1', () => console.log('志愿服务工作台：http://127.0.0.1:' + port));
