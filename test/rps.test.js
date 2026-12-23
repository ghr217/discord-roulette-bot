import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeRpsRound, isRpsFinished } from '../src/rps.js';

const A = 'a';
const B = 'b';

test('石头赢剪刀，剪刀赢布，布赢石头', () => {
  assert.deepEqual(judgeRpsRound(A, B, { [A]: 'rock', [B]: 'scissors' }).winnerId, A);
  assert.deepEqual(judgeRpsRound(A, B, { [A]: 'scissors', [B]: 'paper' }).winnerId, A);
  assert.deepEqual(judgeRpsRound(A, B, { [A]: 'paper', [B]: 'rock' }).winnerId, A);
  assert.equal(judgeRpsRound(A, B, { [A]: 'scissors', [B]: 'rock' }).winnerId, B);
  assert.equal(judgeRpsRound(A, B, { [A]: 'paper', [B]: 'scissors' }).winnerId, B);
  assert.equal(judgeRpsRound(A, B, { [A]: 'rock', [B]: 'paper' }).winnerId, B);
});

test('相同出拳为平局', () => {
  for (const g of ['rock', 'paper', 'scissors']) {
    const r = judgeRpsRound(A, B, { [A]: g, [B]: g });
    assert.equal(r.tie, true);
    assert.equal(r.winnerId, null);
  }
});

test('一方超时未出拳，另一方获胜', () => {
  const r = judgeRpsRound(A, B, { [A]: 'rock' });
  assert.equal(r.winnerId, A);
  assert.equal(r.loserId, B);
  assert.deepEqual(r.missing, [B]);
  const r2 = judgeRpsRound(A, B, { [B]: 'paper' });
  assert.equal(r2.winnerId, B);
  assert.equal(r2.loserId, A);
});

test('双方都未出拳不算胜负', () => {
  const r = judgeRpsRound(A, B, {});
  assert.equal(r.winnerId, null);
  assert.equal(r.missing.length, 2);
});

test('三局两胜，最多 7 轮', () => {
  assert.equal(isRpsFinished({ a: 1, b: 1 }, 2), false);
  assert.equal(isRpsFinished({ a: 2, b: 0 }, 2), true);
  assert.equal(isRpsFinished({ a: 0, b: 2 }, 3), true);
  assert.equal(isRpsFinished({ a: 1, b: 1 }, 3), false);
  assert.equal(isRpsFinished({ a: 1, b: 1 }, 7), true);
  assert.equal(isRpsFinished({ a: 3, b: 3 }, 7), true);
});
