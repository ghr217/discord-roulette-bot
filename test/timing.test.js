import test from 'node:test';
import assert from 'node:assert/strict';
import { turnTiming, REMINDER_SECONDS } from '../src/timing.js';

test('默认 60 秒回合：自动开枪延迟为 60 秒，最后 10 秒提醒', () => {
  const t = turnTiming(1_000_000, 60);
  assert.equal(t.deadline, 1_000_000 + 60_000);
  assert.equal(t.fireDelayMs, 60_000);
  assert.equal(t.reminderDelayMs, 60_000 - REMINDER_SECONDS * 1000);
});

test('配置 30 秒与 180 秒时延迟跟随配置，而不是固定 5 秒', () => {
  assert.equal(turnTiming(0, 30).fireDelayMs, 30_000);
  assert.equal(turnTiming(0, 30).reminderDelayMs, 20_000);
  assert.equal(turnTiming(0, 180).fireDelayMs, 180_000);
  assert.equal(turnTiming(0, 180).reminderDelayMs, 170_000);
});

test('回合秒数不大于提醒提前量时不安排提醒', () => {
  assert.equal(turnTiming(0, 10).reminderDelayMs, null);
  assert.equal(turnTiming(0, 10).fireDelayMs, 10_000);
});
