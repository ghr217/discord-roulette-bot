import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LAST_WORDS_SECONDS, LAST_WORDS_MAX_LENGTH, sanitizeLastWords, lastWordsText, lastWordsLine,
} from '../src/lastWords.js';

test('遗言时限 30 秒、上限 120 字', () => {
  assert.equal(LAST_WORDS_SECONDS, 30);
  assert.equal(LAST_WORDS_MAX_LENGTH, 120);
});

test('遗言空白输入返回空串', () => {
  assert.equal(sanitizeLastWords(undefined), '');
  assert.equal(sanitizeLastWords(null), '');
  assert.equal(sanitizeLastWords(123), '');
  assert.equal(sanitizeLastWords(''), '');
  assert.equal(sanitizeLastWords('   \n\t  '), '');
});

test('遗言合并换行、去首尾空白并截断到 120 字', () => {
  assert.equal(sanitizeLastWords('  我 先\n走了，\n别想我  '), '我 先 走了， 别想我');
  const long = '啊'.repeat(150);
  assert.equal(Array.from(sanitizeLastWords(long)).length, 120);
  assert.equal(sanitizeLastWords('😀'.repeat(121)), '😀'.repeat(120));
});

test('遗言会打断 @ 提及，防止在战报里 ping 人', () => {
  for (const raw of ['@everyone', '@here', '<@123456789>']) {
    const safe = sanitizeLastWords(raw);
    assert.ok(safe.includes('\u200b'));
    assert.notEqual(safe, raw);
  }
  assert.equal(sanitizeLastWords('普通遗言'), '普通遗言');
});

test('战报遗言行包含输家与遗言，无遗言时显示沉默离场', () => {
  assert.equal(lastWordsText('42', '别想我'), '<@42>：「别想我」');
  assert.equal(lastWordsText('42', null), '<@42> 选择沉默离场。');
  assert.equal(lastWordsLine('42', '别想我'), '💬 遗言：<@42>：「别想我」');
  assert.equal(lastWordsLine('42', null), '💬 遗言：<@42> 选择沉默离场。');
  assert.equal(lastWordsLine('42', ''), '💬 遗言：<@42> 选择沉默离场。');
});
