const get = (id) => document.getElementById(id);
const filters = get('filters');
const dialog = get('manual-dialog');
const examples = document.querySelectorAll('.examples button');
let noticeTimer;
let searchVersion = 0;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function api(path, body) {
  const options = body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  };
  const response = globalThis.volunteerBrowserApi
    ? await globalThis.volunteerBrowserApi(path, body)
    : await fetch(path, options);
  if (!response.ok) {
    const payload = await response.json();
    throw new Error(payload.error || '请求失败，请重试。');
  }
  return response;
}
async function json(path, body) {
  return (await api(path, body)).json();
}

const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
  weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function eventTime(event) {
  return timeFormat.format(new Date(event.start_at)) + ' · ' + event.minutes + ' 分钟';
}
function duration(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return (hours ? hours + ' 小时' : '') + (hours && rest ? ' ' : '') +
    (rest || !hours ? rest + ' 分钟' : '');
}
function notice(text) {
  const box = get('notice');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { box.hidden = true; }, 4500);
}

function eventCard(event) {
  const card = element('article', undefined, 'event');
  const top = element('div', undefined, 'event-top');
  top.append(element('span', event.category, 'chip'), element('span', event.id, 'event-code'));
  const bottom = element('div', undefined, 'event-bottom');
  const button = element('button', event.registered ? '已报名' : event.remaining ? '报名' : '已满员', 'outline');
  button.type = 'button';
  button.disabled = Boolean(event.registered || !event.remaining);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const draft = await json('/api/registration/propose', { eventId: event.id });
      dialog.replaceChildren(confirmation(draft, () => dialog.close()));
      if (!dialog.open) dialog.showModal();
    } catch (error) {
      notice(error.message);
    } finally {
      button.disabled = false;
    }
  });
  bottom.append(element('span', '剩余 ' + event.remaining + ' / ' + event.capacity + ' 席', event.remaining ? 'strong' : ''), button);
  card.append(top, element('h3', event.title), element('p', eventTime(event), 'event-time'),
    element('p', event.place, 'event-place'), element('p', event.description, 'event-desc'), bottom);
  return card;
}

async function loadEvents() {
  const version = ++searchVersion;
  const params = new URLSearchParams(new FormData(filters));
  params.set('available', String(get('available').checked));
  const target = get('events');
  try {
    const events = await json('/api/events?' + params);
    if (version !== searchVersion) return;
    get('listing-status').textContent = '共 ' + events.length + ' 场活动';
    target.replaceChildren(...(events.length ? events.map(eventCard) : [element('div', '当前筛选下没有活动。', 'empty')]));
  } catch (error) {
    if (version !== searchVersion) return;
    get('listing-status').textContent = '查询未完成';
    target.replaceChildren(element('div', error.message, 'empty error'));
  }
}

async function loadRegistrations() {
  const target = get('registration-list');
  try {
    const rows = await json('/api/registrations');
    const cards = rows.map((event) => {
      const card = element('article', undefined, 'record');
      card.append(element('h3', event.title), element('p', eventTime(event) + ' · ' + event.place));
      return card;
    });
    target.replaceChildren(...(cards.length ? cards : [element('div', '还没有已确认的报名。', 'empty')]));
  } catch (error) {
    target.replaceChildren(element('div', error.message, 'empty error'));
  }
}

function downloadLink(label, href) {
  const link = element('a', label, 'outline');
  link.href = href;
  if (globalThis.volunteerBrowserApi && href.startsWith('/api/hours.csv?')) {
    link.download = 'volunteer-hours.csv';
    link.addEventListener('click', async (event) => {
      event.preventDefault();
      try {
        const response = await api(href);
        const url = URL.createObjectURL(await response.blob());
        const download = element('a');
        download.href = url;
        download.download = link.download;
        download.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (error) {
        notice(error.message);
      }
    });
  }
  return link;
}

async function loadHours() {
  const target = get('hours');
  const period = get('period').value;
  const query = '?period=' + encodeURIComponent(period);
  try {
    const report = await json('/api/hours' + query);
    if (get('period').value !== period) return;
    const table = element('table');
    const header = table.createTHead().insertRow();
    for (const label of ['日期', '活动', '时长']) {
      const heading = element('th', label);
      heading.scope = 'col';
      header.append(heading);
    }
    const body = table.createTBody();
    for (const record of report.rows) {
      const row = body.insertRow();
      for (const value of [record.date, record.title, duration(record.minutes)]) row.insertCell().textContent = value;
    }
    target.replaceChildren(element('strong', duration(report.totalMinutes)),
      element('p', report.range ? report.range.join(' 至 ') : '全部已完成记录'),
      table, downloadLink('下载时长 CSV', '/api/hours.csv' + query));
  } catch (error) {
    if (get('period').value === period) target.replaceChildren(element('p', error.message, 'error'));
  }
}

function confirmation(draft, finish = () => {}) {
  const card = element('section', undefined, 'confirmation');
  const title = element('h3', '待确认 · ' + draft.event.title);
  const status = element('p', '确认卡有效期为 5 分钟。', 'confirmation-status');
  status.setAttribute('role', 'status');
  const actions = element('div', undefined, 'actions');
  const confirm = element('button', '确认报名', 'primary');
  const cancel = element('button', '放弃', 'outline');
  async function resolveDraft(action) {
    confirm.disabled = true;
    cancel.disabled = true;
    try {
      const { status: result } = await json('/api/registration/resolve', { token: draft.token, action });
      const message = result === 'confirmed' ? '报名成功' : '已放弃本次报名';
      title.textContent = message + ' · ' + draft.event.title;
      status.textContent = result === 'confirmed' ? '可在「我的记录」查看。' : '活动名额保持原状。';
      actions.remove();
      notice(message);
      finish();
      void loadEvents();
      if (!get('records').hidden) void loadRegistrations();
    } catch (error) {
      status.textContent = error.message;
      status.classList.add('error');
      confirm.disabled = false;
      cancel.disabled = false;
    }
  }
  confirm.type = 'button';
  cancel.type = 'button';
  confirm.addEventListener('click', () => resolveDraft('confirm'));
  cancel.addEventListener('click', () => resolveDraft('cancel'));
  actions.append(confirm, cancel);
  card.append(title, element('p', eventTime(draft.event) + ' · ' + draft.event.place), status, actions);
  return card;
}

const toolLabels = {
  search_events: '查询活动',
  prepare_registration: '生成确认卡',
  list_registrations: '查询报名',
  summarize_hours: '统计时长',
  export_hours_csv: '生成下载入口',
};
function appendTrace(trace, event) {
  const details = element('details');
  const status = event.result?.error ? ' · 需检查' : '';
  const summary = element('summary', (toolLabels[event.name] || '工具调用') + status);
  summary.append(element('code', event.name));
  const payload = JSON.stringify({ 参数: event.args, 结果: event.result }, null, 2);
  details.append(summary, element('pre', payload));
  trace.append(details);
}

async function consumeStream(response, onEvent) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += value;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) if (line) onEvent(JSON.parse(line));
    }
  } finally {
    reader.releaseLock();
  }
}

async function sendAgent(event) {
  event.preventDefault();
  const input = get('request');
  const text = input.value.trim();
  if (!text || get('send').disabled) return;
  const output = get('agent-output');
  const trace = element('div', undefined, 'trace');
  trace.hidden = true;
  trace.append(element('p', '执行过程（点击可看参数和结果）', 'trace-label'));
  const state = element('p', '正在等待本地模型…', 'agent-state');
  const submit = get('send');
  const currentDraft = output.querySelector('.confirmation .actions');
  if (currentDraft) {
    notice('请先处理当前报名确认卡。');
    return;
  }
  submit.disabled = true;
  output.replaceChildren(element('p', text, 'user-query'), trace, state);
  let finished = false;
  try {
    const response = await api('/api/agent', { text });
    await consumeStream(response, (message) => {
      if (message.type === 'tool') {
        trace.hidden = false;
        appendTrace(trace, message);
        state.textContent = '工具已返回，等待下一步…';
      }
      if (message.type === 'done') {
        finished = true;
        state.replaceWith(element('p', message.reply, 'agent-reply'));
        if (message.draft) output.append(confirmation(message.draft));
        if (message.download) output.append(downloadLink(message.download.label, message.download.href));
      }
      if (message.type === 'error') {
        finished = true;
        state.classList.add('error');
        state.textContent = message.error;
      }
    });
    if (!finished) throw new Error('Agent 连接提前结束，请重试。');
  } catch (error) {
    state.classList.add('error');
    state.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

filters.addEventListener('submit', (event) => { event.preventDefault(); void loadEvents(); });
for (const select of filters.querySelectorAll('select')) select.addEventListener('change', loadEvents);
get('available').addEventListener('change', loadEvents);
get('period').addEventListener('change', loadHours);
get('agent-form').addEventListener('submit', sendAgent);
for (const button of examples) button.addEventListener('click', () => {
  get('request').value = button.textContent;
  get('request').focus();
});
for (const tab of document.querySelectorAll('[data-view]')) {
  tab.addEventListener('click', () => {
    const showRecords = tab.dataset.view === 'records';
    for (const item of document.querySelectorAll('[data-view]')) {
      item.setAttribute('aria-pressed', String(item === tab));
    }
    get('activities').hidden = showRecords;
    get('records').hidden = !showRecords;
    if (showRecords) {
      void loadRegistrations();
      void loadHours();
    } else {
      void loadEvents();
    }
  });
}
void loadEvents();
json('/api/config').then(({ model, label }) => {
  get('model-label').textContent = label ?? 'Ollama · ' + model;
}).catch(() => {});
