import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCommands, VARIANTS } from '../src/commands.js';

const commands = buildCommands();
const byName = name => commands.find(c => c.name === name);

test('顶层指令为 roulette、rps 与 bomb', () => {
  assert.deepEqual(commands.map(c => c.name), ['roulette', 'rps', 'bomb']);
  assert.equal(byName('rps').name_localizations['zh-CN'], '猜拳');
  assert.equal(byName('bomb').name_localizations['zh-CN'], '传炸弹');
});

test('/传炸弹 提供 发起 / 加入 / 帮助 三个子命令', () => {
  const bomb = byName('bomb');
  assert.deepEqual(bomb.options.map(o => o.name), ['start', 'join', 'help']);
  assert.deepEqual(bomb.options.map(o => o.name_localizations['zh-CN']), ['发起', '加入', '帮助']);
  for (const sub of bomb.options) assert.equal(sub.options?.length ?? 0, 0);
});

test('/猜拳 提供 挑战 / 加入 / 帮助 三个子命令', () => {
  const rps = byName('rps');
  assert.deepEqual(rps.options.map(o => o.name), ['challenge', 'join', 'help']);
  assert.deepEqual(rps.options.map(o => o.name_localizations['zh-CN']), ['挑战', '加入', '帮助']);
});

test('/猜拳 挑战 的选项为可选的对手与开放加入', () => {
  const challenge = byName('rps').options.find(o => o.name === 'challenge');
  const opponent = challenge.options.find(o => o.name === 'opponent');
  const open = challenge.options.find(o => o.name === 'open');
  assert.equal(opponent.type, 6); // USER
  assert.equal(opponent.required, false);
  assert.equal(opponent.name_localizations['zh-CN'], '对手');
  assert.equal(open.type, 5); // BOOLEAN
  assert.equal(open.required, false);
  assert.equal(open.name_localizations['zh-CN'], '开放加入');
});

test('/轮盘 不再包含 猜拳 子命令，且保留原有子命令', () => {
  const roulette = byName('roulette');
  const subs = roulette.options.map(o => o.name);
  assert.ok(!subs.includes('rps'));
  assert.deepEqual(subs, ['duel', 'group', 'join', 'predict', 'config', 'theme', 'settheme', 'points', 'leaderboard', 'help']);
  for (const sub of roulette.options) {
    for (const opt of sub.options ?? []) {
      if (opt.name === 'variant') {
        assert.deepEqual(opt.choices.map(c => c.value), ['normal', 'crazy', 'reverse', 'mystery']);
      }
    }
  }
  assert.ok(!('rps' in VARIANTS));
});
