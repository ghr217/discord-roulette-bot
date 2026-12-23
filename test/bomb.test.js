import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rollFuseMs, pickInitialHolder, eligiblePassTargets, canDefuse, dangerLevel,
  resolveDefuse, pickExplosionTarget, formatDuration, buildBombReport,
  bombFlavor, BOMB_FLAVORS,
  resolveBombMuteMinutes, BOMB_LOBBY_SECONDS, BOMB_MUTE_MINUTES,
  BOMB_MIN_FUSE_SECONDS, BOMB_MAX_FUSE_SECONDS, BOMB_WIN_POINTS,
} from '../src/bomb.js';

const P = ['a', 'b', 'c'];

test('传炸弹大厅等待 2 分钟，禁言分钟跟随服务器配置', () => {
  assert.equal(BOMB_LOBBY_SECONDS, 120);
  assert.equal(BOMB_MUTE_MINUTES, 2);
  assert.equal(resolveBombMuteMinutes({ timeoutMinutes: 2 }), 2);
  assert.equal(resolveBombMuteMinutes({ timeoutMinutes: 7 }), 7);
  assert.equal(resolveBombMuteMinutes({ timeoutMinutes: '3' }), 3);
  assert.equal(resolveBombMuteMinutes({}), 2);
  assert.equal(resolveBombMuteMinutes({ timeoutMinutes: 0 }), 2);
  assert.equal(resolveBombMuteMinutes({ timeoutMinutes: 9999 }), 1440);
});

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
  const rng = () => 0;
  const natural = buildBombReport({ kind: 'natural', holderId: 'a', passes: 4, durationSeconds: 120, finalHolderId: 'a', mutedMinutes: 5, rng });
  assert.match(natural, /很遗憾，炸弹最终选择了 <@a>/);
  assert.match(natural, /总传递次数：4 次/);
  assert.match(natural, /本局持续时间：120 秒/);
  assert.match(natural, /最终持有者：<@a>/);
  assert.match(natural, /禁言 5 分钟/);
  const fail = buildBombReport({ kind: 'defuse_fail', holderId: 'a', defuserId: 'a', passes: 2, durationSeconds: 30, finalHolderId: 'a', mutedMinutes: 10, rng });
  assert.match(fail, /拆弹失败/);
  assert.match(fail, /禁言 10 分钟/);
  const success = buildBombReport({ kind: 'defuse_success', holderId: 'a', defuserId: 'a', targetId: 'b', passes: 3, durationSeconds: 45, finalHolderId: 'b', mutedMinutes: 5, rng });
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
    rng: () => 0,
  });
  assert.match(report, /幸存者奖励：<@a> \+10 分/);
});

const FLAVOR_VARS = {
  lobby: { hostId: 'h' },
  join: { userId: 'u' },
  start: { holderId: 'h', count: 3 },
  pass: { from: 'a', to: 'b' },
  defuseAnnounce: { defuserId: 'd' },
  explode: { holderId: 'h' },
  defuseFail: { defuserId: 'd' },
  defuseSuccess: { defuserId: 'd', targetId: 't' },
};

test('随机文案池：每个类型都有多条，rng 边界稳定，未知类型返回空串', () => {
  assert.equal(bombFlavor('unknown', {}, () => 0), '');
  for (const [kind, pool] of Object.entries(BOMB_FLAVORS)) {
    assert.ok(pool.length >= 6, `${kind} 至少应有 6 条文案`);
    const vars = FLAVOR_VARS[kind];
    assert.equal(bombFlavor(kind, vars, () => 0), bombFlavor(kind, vars, () => -1));
    assert.equal(bombFlavor(kind, vars, () => 0), bombFlavor(kind, vars, () => Number.NaN));
    assert.equal(bombFlavor(kind, vars, () => 0.999999), bombFlavor(kind, vars, () => 1));
    assert.notEqual(bombFlavor(kind, vars, () => 0), bombFlavor(kind, vars, () => 0.999999));
  }
});

test('随机文案全部替换占位符并保留正确的 @ 提及', () => {
  for (const [kind, pool] of Object.entries(BOMB_FLAVORS)) {
    const vars = FLAVOR_VARS[kind];
    for (let i = 0; i < pool.length; i++) {
      const text = bombFlavor(kind, vars, () => i / pool.length);
      assert.doesNotMatch(text, /\{\w+\}/, `${kind} 第 ${i + 1} 条仍有未替换的占位符`);
      for (const value of Object.values(vars)) {
        assert.ok(text.includes(String(value)), `${kind} 第 ${i + 1} 条缺少 ${value}`);
      }
      if (kind !== 'start' && kind !== 'lobby') assert.match(text, /<@[a-z]>/);
    }
  }
});

test('三种战报的每条随机开头都保留关键提及、统计、禁言与积分', () => {
  const cases = [
    { kind: 'natural', flavor: 'explode', mentions: ['<@h>'] },
    { kind: 'defuse_fail', flavor: 'defuseFail', mentions: ['<@d>'] },
    { kind: 'defuse_success', flavor: 'defuseSuccess', mentions: ['<@d>', '<@t>'] },
  ];
  for (const { kind, flavor, mentions } of cases) {
    const count = BOMB_FLAVORS[flavor].length;
    for (let i = 0; i < count; i++) {
      const report = buildBombReport({
        kind, holderId: 'h', defuserId: 'd', targetId: 't',
        passes: 4, durationSeconds: 120, finalHolderId: 'h', mutedMinutes: 5,
        pointsText: '🏅 本局幸存者奖励：<@h> +10 分',
        rng: () => i / count,
      });
      for (const mention of mentions) assert.ok(report.includes(mention), `${kind} 缺少 ${mention}`);
      assert.match(report, /奖励：禁言 5 分钟/);
      assert.match(report, /总传递次数：4 次/);
      assert.match(report, /本局持续时间：120 秒/);
      assert.match(report, /最终持有者：<@h>/);
      assert.match(report, /幸存者奖励：<@h> \+10 分/);
    }
  }
});
