import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBusiness } from '../src/business.js';

function fixture(context) {
  let now = new Date('2026-12-30T00:00:00Z');
  const business = createBusiness(':memory:', () => now);
  context.after(() => business.close());
  return { business, moveClock: (milliseconds) => { now = new Date(now.getTime() + milliseconds); } };
}

test('草稿不占名额，确认只写入一次，另一张同活动草稿无法重复报名', (context) => {
  const { business } = fixture(context);
  const activities = business.search({ scope: 'weekend', keyword: '图书馆', available: true });
  assert.equal(activities.length, 2);
  const [first] = activities;
  assert.equal(first.start_at.slice(0, 10), '2027-01-02');
  const draft = business.propose(first.id);
  const secondDraft = business.propose(first.id);
  assert.equal(business.registrations().length, 0);
  assert.equal(business.search({ keyword: first.id })[0].remaining, first.remaining);
  assert.equal(business.resolve(draft.token, 'confirm').event.remaining, first.remaining - 1);
  assert.equal(business.resolve(draft.token, 'confirm').status, 'confirmed');
  assert.throws(() => business.resolve(secondDraft.token, 'confirm'), /已经报名/);
  assert.equal(business.registrations().length, 1);
});

test('满员、取消和过期均无法写入报名', (context) => {
  const { business, moveClock } = fixture(context);
  const full = business.search({ keyword: '无障碍' })[0];
  const available = business.search({ available: true })[0];
  assert.throws(() => business.propose(full.id), /已满/);
  const cancelled = business.propose(available.id);
  business.resolve(cancelled.token, 'cancel');
  assert.throws(() => business.resolve(cancelled.token, 'confirm'), /已处理/);
  const stale = business.propose(available.id);
  moveClock(5 * 60_000);
  assert.throws(() => business.resolve(stale.token, 'confirm'), /已过期/);
  assert.equal(business.resolve(stale.token, 'cancel').status, 'cancelled');
  assert.equal(business.registrations().length, 0);
});

test('上周以北京时间周一划分，CSV 合计与查询一致', (context) => {
  const { business } = fixture(context);
  assert.deepEqual(business.hours().range, ['2026-12-21', '2026-12-27']);
  assert.equal(business.hours('last_week').totalMinutes, 210);
  assert.equal(business.hours('all').totalMinutes, 270);
  assert.match(business.exportHours('last_week'), /^\uFEFF.*\r\n[\s\S]*"合计","210"\r\n$/);
});
