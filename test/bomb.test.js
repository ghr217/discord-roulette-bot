import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rollFuseMs, pickInitialHolder, eligiblePassTargets, canDefuse, dangerLevel,
  resolveDefuse, pickExplosionTarget, formatDuration, buildBombReport,
  BOMB_MIN_FUSE_SECONDS, BOMB_MAX_FUSE_SECONDS, BOMB_WIN_POINTS,
} from '../src/bomb.js';

const P = ['a', 'b', 'c'];

test('隐藏引信在 90–150 秒之间', () => {
  assert.equal(rollFuseMs(() => 0), BOMB_MIN_FUSE_SECONDS * 1000);
  assert.equal(rollFuseMs(() => 1), BOMB_MAX_FUSE_SECONDS * 1000);
  const mid = rollFuseMs(() => 0.5);
  assert.ok(mid >= BOMB_MIN_FUSE_SECONDS * 1000 && mid <= BOMB_MAX_FUSE_SECONDS * 1000);
});

test('开局随机选择持有人', () => {
  assert.equal(pickInitialHolder(P, () => 0), 'a');
  assert.equal(pickInitialHolder(P, () => 0.99), 'c');
});

test('不能传给自己或上一位持有者', () => {
  assert.deepEqual(eligiblePassTargets(P, 'a', null), ['b', 'c']);
  assert.deepEqual(eligiblePassTargets(P, 'b', 'a'), ['c']);
  assert.deepEqual(eligiblePassTargets(['a', 'b'], 'a', 'b'), []);
});

test('第一次拿到不能拆弹，第二次起解锁', () => {
  assert.equal(canDefuse({ a: 1 }, 'a'), false);
  assert.equal(canDefuse({ a: 2 }, 'a'), true);
  assert.equal(canDefuse({}, 'a'), false);
});

test('危险等级三档与边界', () => {
  assert.deepEqual(dangerLevel(150000, 150000).key, 'safe');
  assert.deepEqual(dangerLevel(150000, 150000).emoji, '🟢');
  assert.equal(dangerLevel(100001, 150000).key, 'safe');
  assert.equal(dangerLevel(100000, 150000).key, 'warn');
  assert.equal(dangerLevel(50001, 150000).key, 'warn');
  assert.equal(dangerLevel(50000, 150000).key, 'warn');
  assert.equal(dangerLevel(49999, 150000).key, 'danger');
  assert.equal(dangerLevel(0, 150000).key, 'danger');
  assert.equal(dangerLevel(150000, 150000).label, '安全');
  assert.equal(dangerLevel(75000, 150000).label, '警惕');
  assert.equal(dangerLevel(10000, 150000).label, '危险');
});

test('拆弹成功率 50%', () => {
  assert.equal(resolveDefuse(0), true);
  assert.equal(resolveDefuse(0.4999), true);
  assert.equal(resolveDefuse(0.5), false);
  assert.equal(resolveDefuse(0.99), false);
});

test('拆弹成功随机指定其他参与者，没有其他人则自己承担', () => {
  assert.equal(pickExplosionTarget(P, 'a', () => 0), 'b');
  assert.equal(pickExplosionTarget(P, 'a', () => 0.99), 'c');
  assert.equal(pickExplosionTarget(['a'], 'a'), 'a');
  assert.notEqual(pickExplosionTarget(P, 'b', () => 0.3), 'b');
});

test('战报包含传递次数、持续时间与最终持有者', () => {
  const natural = buildBombReport({ kind: 'natural', holderId: 'a', passes: 4, durationSeconds: 120, finalHolderId: 'a', mutedMinutes: 5 });
  assert.match(natural, /很遗憾，炸弹最终选择了 <@a>/);
  assert.match(natural, /总传递次数：4 次/);
  assert.match(natural, /本局持续时间：120 秒/);
  assert.match(natural, /最终持有者：<@a>/);
  assert.match(natural, /禁言 5 分钟/);
  const fail = buildBombReport({ kind: 'defuse_fail', holderId: 'a', defuserId: 'a', passes: 2, durationSeconds: 30, finalHolderId: 'a', mutedMinutes: 10 });
  assert.match(fail, /拆弹失败/);
  assert.match(fail, /禁言 10 分钟/);
  const success = buildBombReport({ kind: 'defuse_success', holderId: 'a', defuserId: 'a', targetId: 'b', passes: 3, durationSeconds: 45, finalHolderId: 'b', mutedMinutes: 5 });
  assert.match(success, /拆弹成功/);
  assert.match(success, /<@b>/);
  assert.equal(formatDuration(59.6), '60 秒');
});

test('传炸弹幸存者积分与战报积分行', () => {
  assert.equal(BOMB_WIN_POINTS, 10);
  const report = buildBombReport({
    kind: 'defuse_success', holderId: 'a', defuserId: 'a', targetId: 'b',
    passes: 3, durationSeconds: 45, finalHolderId: 'b', mutedMinutes: 5,
    pointsText: '🏅 本局幸存者奖励：<@a> +10 分',
  });
  assert.match(report, /幸存者奖励：<@a> \+10 分/);
});
