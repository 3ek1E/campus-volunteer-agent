import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });
const dateKey = (date) => dayFormat.format(date);
const shift = (day, days) => {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const weekday = (day) => new Date(day + 'T00:00:00Z').getUTCDay();
const monday = (day) => shift(day, -((weekday(day) + 6) % 7));
const weekend = (day) => shift(day, (6 - weekday(day) + 7) % 7 || 7);

const activities = [
  ['LIB', '图书馆书架整理', '文化服务', 0, '09:00', 120, '图书馆一楼服务台', 12, 5, '按索书号整理书架，协助归还图书上架。'],
  ['ECO', '校园绿地维护', '绿色校园', 0, '14:00', 90, '南门志愿集合点', 10, 4, '清理步道周边废弃物，协助花坛日常养护。'],
  ['DOC', '图书馆数字资料校对', '文化服务', 1, '10:00', 90, '图书馆二楼研讨室', 8, 2, '校对公开展览资料的文字与编目字段。'],
  ['AID', '无障碍路线体验', '校园互助', 1, '14:00', 120, '学生服务中心门厅', 10, 10, '按体验清单记录校内无障碍路线的通行情况。'],
  ['KIT', '公益物资整理', '校园互助', 2, '16:00', 60, '学生服务中心活动室', 15, 8, '分类清点活动物资，制作交接清单。'],
];
export const categories = ['文化服务', '绿色校园', '校园互助'];
export const periods = ['last_week', 'all'];
export const periodName = { last_week: '上周', all: '全部' };

export class BusinessError extends Error {}

export function createBusiness(filename, clock = () => new Date()) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL,
      start_at TEXT NOT NULL, minutes INTEGER NOT NULL, place TEXT NOT NULL,
      capacity INTEGER NOT NULL, occupied INTEGER NOT NULL, description TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS registrations (
      event_id TEXT PRIMARY KEY REFERENCES events(id), registered_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS drafts (
      token TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id),
      expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
    );
  `);

  const eventSelect = `
    SELECT e.*, e.capacity - e.occupied - (r.event_id IS NOT NULL) AS remaining,
      (r.event_id IS NOT NULL) AS registered
    FROM events e LEFT JOIN registrations r ON r.event_id = e.id
  `;
  const insertEvent = db.prepare('INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const getEvent = db.prepare(eventSelect + ' WHERE e.id = ?');
  const idPattern = /^[A-Z]{3}-\d{8}$/;

  function seedEvents(now) {
    const day = dateKey(now);
    const saturday = weekend(day);
    for (const [code, title, category, offset, time, minutes, place, capacity, occupied, description] of activities) {
      const startDay = shift(saturday, offset);
      const id = code + '-' + startDay.replaceAll('-', '');
      insertEvent.run(id, title, category, startDay + 'T' + time + ':00+08:00',
        minutes, place, capacity, occupied, description);
    }
  }

  function checkEvent(event, now) {
    if (!event) throw new BusinessError('活动编号未找到，请重新查询。');
    if (event.registered) throw new BusinessError('你已经报名该活动，可在「我的记录」查看。');
    if (new Date(event.start_at) <= now) throw new BusinessError('活动已开始，报名已截止。');
    if (event.remaining <= 0) throw new BusinessError('该活动名额已满，请选择其他活动。');
    const conflict = db.prepare(`
      SELECT e.title FROM registrations r JOIN events e ON r.event_id = e.id
      WHERE unixepoch(e.start_at) < unixepoch(?) + ? * 60
        AND unixepoch(e.start_at) + e.minutes * 60 > unixepoch(?)
      LIMIT 1
    `).get(event.start_at, event.minutes, event.start_at);
    if (conflict) throw new BusinessError('时间与已报名的「' + conflict.title + '」冲突。');
  }

  function search({ scope = 'upcoming', category = '', keyword = '', available = false } = {}) {
    if (!['upcoming', 'weekend'].includes(scope) || (category && !categories.includes(category))) {
      throw new BusinessError('请检查活动范围和分类。');
    }
    if (typeof keyword !== 'string' || keyword.length > 40 || typeof available !== 'boolean') {
      throw new BusinessError('请检查筛选条件。');
    }
    const now = clock();
    seedEvents(now);
    const day = dateKey(now);
    const firstDay = weekend(day);
    return db.prepare(eventSelect + ' WHERE unixepoch(e.start_at) > unixepoch(?) ORDER BY e.start_at, e.id')
      .all(now.toISOString())
      .filter((event) => scope !== 'weekend' || [firstDay, shift(firstDay, 1)].includes(event.start_at.slice(0, 10)))
      .filter((event) => !category || event.category === category)
      .filter((event) => !keyword.trim() || (event.title + event.id).includes(keyword.trim()))
      .filter((event) => !available || (event.remaining > 0 && !event.registered))
      .slice(0, 20);
  }

  function propose(eventId) {
    if (typeof eventId !== 'string' || !idPattern.test(eventId)) throw new BusinessError('活动编号格式有误。');
    const now = clock();
    const event = getEvent.get(eventId);
    checkEvent(event, now);
    const token = randomUUID();
    const expiresAt = now.getTime() + 5 * 60_000;
    db.prepare('INSERT INTO drafts (token, event_id, expires_at) VALUES (?, ?, ?)').run(token, eventId, expiresAt);
    return { token, event, expiresAt };
  }

  function resolve(token, action) {
    if (typeof token !== 'string' || !/^[a-f0-9-]{36}$/.test(token) || !['confirm', 'cancel'].includes(action)) {
      throw new BusinessError('确认请求无效，请重新发起报名。');
    }
    const now = clock();
    db.exec('BEGIN IMMEDIATE');
    try {
      const draft = db.prepare('SELECT * FROM drafts WHERE token = ?').get(token);
      if (!draft) throw new BusinessError('确认请求不存在，请重新发起报名。');
      const event = getEvent.get(draft.event_id);
      if (draft.status === 'confirmed' && action === 'confirm') {
        db.exec('COMMIT');
        return { status: 'confirmed', event };
      }
      if (draft.status === 'cancelled' && action === 'cancel') {
        db.exec('COMMIT');
        return { status: 'cancelled', event };
      }
      if (draft.status !== 'pending') throw new BusinessError('该确认请求已处理。');
      if (action === 'confirm' && draft.expires_at <= now.getTime()) {
        throw new BusinessError('确认已过期，请重新发起报名。');
      }
      if (action === 'confirm') {
        checkEvent(event, now);
        db.prepare('INSERT INTO registrations VALUES (?, ?)').run(event.id, now.toISOString());
      }
      const status = action === 'confirm' ? 'confirmed' : 'cancelled';
      db.prepare('UPDATE drafts SET status = ? WHERE token = ?').run(status, token);
      const updated = getEvent.get(event.id);
      db.exec('COMMIT');
      return { status, event: updated };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function registrations() {
    return db.prepare(`
      SELECT e.id, e.title, e.place, e.start_at, e.minutes, r.registered_at
      FROM registrations r JOIN events e ON r.event_id = e.id ORDER BY e.start_at DESC
    `).all();
  }

  function hours(period = 'last_week') {
    if (!periods.includes(period)) throw new BusinessError('统计范围仅支持上周或全部。');
    const thisMonday = monday(dateKey(clock()));
    const lastMonday = shift(thisMonday, -7);
    const rows = [
      { date: shift(lastMonday, 1), title: '校史馆导览协助', minutes: 120 },
      { date: shift(lastMonday, 3), title: '社区公益资料整理', minutes: 90 },
      { date: shift(lastMonday, -3), title: '校园旧书分类', minutes: 60 },
    ].filter((row) => period === 'all' || row.date >= lastMonday);
    return {
      period, range: period === 'last_week' ? [lastMonday, shift(thisMonday, -1)] : null,
      rows, totalMinutes: rows.reduce((total, row) => total + row.minutes, 0),
    };
  }

  function exportHours(period) {
    const report = hours(period);
    const rows = [['日期', '活动', '时长（分钟）'], ...report.rows.map((row) => [row.date, row.title, row.minutes]),
      ['', '合计', report.totalMinutes]];
    return '\uFEFF' + rows.map((row) => row.map((value) => '"' + String(value).replaceAll('"', '""') + '"').join(',')).join('\r\n') + '\r\n';
  }

  return { search, propose, resolve, registrations, hours, exportHours, close: () => db.close() };
}
