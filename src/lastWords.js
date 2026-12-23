// 输家遗言：纯文本处理逻辑（不依赖 discord.js），方便单元测试。
export const LAST_WORDS_SECONDS = 30;
export const LAST_WORDS_MAX_LENGTH = 120;

/**
 * 清理输家填写的一句话：
 * 合并换行与连续空白、去首尾空白、按字符截断到 120 字；
 * 在 @ 后插入零宽字符，避免遗言里的 @everyone / @here / <@用户> 触发提及。
 */
export function sanitizeLastWords(raw) {
  if (typeof raw !== 'string') return '';
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  const clipped = Array.from(normalized).slice(0, LAST_WORDS_MAX_LENGTH).join('');
  return clipped.replace(/@/g, '@\u200b');
}

/** 遗言弹窗/历史记录里的正文；跳过、超时或重启恢复时没有内容，显示沉默离场。 */
export function lastWordsText(loserId, lastWords) {
  if (lastWords) return `<@${loserId}>：「${lastWords}」`;
  return `<@${loserId}> 选择沉默离场。`;
}

/** 写入 game_history.report 的遗言行。 */
export function lastWordsLine(loserId, lastWords) {
  return `💬 遗言：${lastWordsText(loserId, lastWords)}`;
}
