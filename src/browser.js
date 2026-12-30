import initializeSQLite from 'sql.js';
import wasmBinary from 'sql.js/dist/sql-wasm.wasm';
import { BusinessError, createBusinessFromDatabase } from './business-core.js';
import { runAgent } from './agent.js';
import { cloudChat, cloudConfiguration } from './browser-model.js';

const storageKey = 'campus-volunteer.sqlite.v1';
const settings = document.getElementById('cloud-settings');
const form = document.getElementById('cloud-config');
const configStatus = document.getElementById('cloud-status');
let cloudConfig;

function modelLabel() {
  document.getElementById('model-label').textContent = cloudConfig
    ? '云端模型 · ' + cloudConfig.model : '网页版 · 可连接云模型';
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  try {
    const fields = new FormData(form);
    cloudConfig = cloudConfiguration(fields.get('endpoint'), fields.get('model'), fields.get('key'));
    form.elements.key.value = '';
    configStatus.textContent = '配置已保存到当前页面。运行 Agent 时会连接模型。';
  } catch (error) {
    configStatus.textContent = error.message;
  }
  modelLabel();
});
form.elements.disconnect.addEventListener('click', () => {
  cloudConfig = undefined;
  form.elements.key.value = '';
  configStatus.textContent = '已清除当前页面的模型配置。';
  modelLabel();
});

function readDatabase() {
  try {
    const stored = localStorage.getItem(storageKey);
    return stored ? Uint8Array.from(atob(stored), (character) => character.charCodeAt(0)) : undefined;
  } catch {
    return undefined;
  }
}

function saveDatabase(raw) {
  try {
    const bytes = raw.export();
    raw.exec('PRAGMA foreign_keys = ON');
    let text = '';
    for (let start = 0; start < bytes.length; start += 8192) {
      text += String.fromCharCode(...bytes.subarray(start, start + 8192));
    }
    localStorage.setItem(storageKey, btoa(text));
  } catch {
    document.getElementById('storage-status').textContent = '当前浏览器仅保存在本次访问中';
  }
}

function browserDatabase(raw) {
  function use(sql, args, operation) {
    const statement = raw.prepare(sql, args);
    try { return operation(statement); } finally { statement.free(); }
  }
  return {
    exec: (sql) => raw.exec(sql),
    prepare: (sql) => ({
      run: (...args) => use(sql, args, (statement) => { statement.step(); }),
      get: (...args) => use(sql, args, (statement) => statement.step() ? statement.getAsObject() : undefined),
      all: (...args) => use(sql, args, (statement) => {
        const rows = [];
        while (statement.step()) rows.push(statement.getAsObject());
        return rows;
      }),
    }),
    close: () => raw.close(),
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
}

function agentStream(text, business, config, save) {
  const abort = new AbortController();
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (data) => controller.enqueue(encoder.encode(JSON.stringify(data) + '\n'));
      try {
        const data = await runAgent({
          text, business, config, emit, signal: abort.signal, modelChat: cloudChat,
        });
        save();
        if (!abort.signal.aborted) emit({ type: 'done', ...data });
      } catch (error) {
        if (!abort.signal.aborted) emit({
          type: 'error', error: error instanceof BusinessError ? error.message : 'Agent 暂时不可用，请重试。',
        });
      } finally {
        if (!abort.signal.aborted) controller.close();
      }
    },
    cancel() { abort.abort(); },
  });
  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } });
}

function browserApi(business, save) {
  return async (path, body) => {
    const url = new URL(path, 'https://volunteer.invalid');
    const query = url.searchParams;
    const period = query.get('period') || 'last_week';
    try {
      switch (url.pathname) {
        case '/api/config':
          return json({ label: '网页版 · 可连接云模型' });
        case '/api/events': {
          const events = business.search({
            scope: query.get('scope') || 'upcoming', category: query.get('category') || '',
            keyword: query.get('keyword') || '', available: query.get('available') === 'true',
          });
          save();
          return json(events);
        }
        case '/api/registrations': return json(business.registrations());
        case '/api/hours': return json(business.hours(period));
        case '/api/hours.csv':
          return new Response(business.exportHours(period), { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
        case '/api/registration/propose': {
          const draft = business.propose(body.eventId);
          return json(draft);
        }
        case '/api/registration/resolve': {
          const result = business.resolve(body.token, body.action);
          if (result.status === 'confirmed') save();
          return json(result);
        }
        case '/api/agent':
          if (!cloudConfig) {
            settings.open = true;
            form.elements.key.focus();
            return json({ error: '请先填写并保存云模型配置。' }, 400);
          }
          if (typeof body?.text !== 'string' || !body.text.trim() || body.text.length > 400) {
            return json({ error: '请输入 1 到 400 个字符。' }, 400);
          }
          return agentStream(body.text.trim(), business, cloudConfig, save);
        default:
          return json({ error: '没有找到这个操作。' }, 404);
      }
    } catch (error) {
      const known = error instanceof BusinessError;
      return json({ error: known ? error.message : '浏览器业务执行失败，请刷新后重试。' }, known ? 400 : 500);
    }
  };
}

async function start() {
  const SQLite = await initializeSQLite({ wasmBinary });
  let raw;
  try { raw = new SQLite.Database(readDatabase()); } catch { raw = new SQLite.Database(); }
  const business = createBusinessFromDatabase(browserDatabase(raw), () => crypto.randomUUID());
  globalThis.volunteerBrowserApi = browserApi(business, () => saveDatabase(raw));
  await import('../public/app.js');
}
start().catch(() => {
  document.getElementById('listing-status').textContent = '浏览器初始化失败，请使用最新版 Edge、Chrome 或 Firefox 打开。';
});
