// 传炸弹：纯规则逻辑（不依赖 discord.js），方便单元测试。
export const BOMB_MIN_PLAYERS = 3;
export const BOMB_MAX_PLAYERS = 8;
export const BOMB_LOBBY_SECONDS = 180;
export const BOMB_MIN_FUSE_SECONDS = 90;
export const BOMB_MAX_FUSE_SECONDS = 150;
export const BOMB_DEFUSE_CHANCE = 0.5;
export const BOMB_TARGET_SECONDS = 30;
export const BOMB_MUTE_MINUTES = 5;
export const BOMB_DEFUSE_FAIL_MUTE_MINUTES = 10;
export const BOMB_WIN_POINTS = 10;

/** 隐藏引信：90–150 秒之间随机。 */
export function rollFuseMs(rng = Math.random) {
  return Math.round(BOMB_MIN_FUSE_SECONDS * 1000 + rng() * (BOMB_MAX_FUSE_SECONDS - BOMB_MIN_FUSE_SECONDS) * 1000);
}

/** 开局随机选一名持有人。 */
export function pickInitialHolder(players, rng = Math.random) {
  return players[Math.floor(rng() * players.length)];
}

/** 可以传给谁：不能传给自己，也不能原路传回上一位持有者。 */
export function eligiblePassTargets(players, holderId, previousHolderId) {
  return players.filter(id => id !== holderId && id !== previousHolderId);
}

/** 本局第一次拿到炸弹不能拆弹，第二次及以后解锁（永久）。 */
export function canDefuse(holdCounts, userId) {
  return (holdCounts?.[userId] ?? 0) >= 2;
}

/**
 * 危险等级：按剩余时间占引信的比例划分。
 * > 2/3 安全（绿），1/3–2/3 警惕（黄），< 1/3 危险（红）。绝不返回具体秒数。
 */
export function dangerLevel(remainingMs, fuseMs) {
  const ratio = fuseMs > 0 ? remainingMs / fuseMs : 0;
  if (ratio > 2 / 3) return { key: 'safe', emoji: '🟢', label: '安全' };
  if (ratio >= 1 / 3) return { key: 'warn', emoji: '🟡', label: '警惕' };
  return { key: 'danger', emoji: '🔴', label: '危险' };
}

/** 拆弹判定：roll < 0.5 成功。 */
export function resolveDefuse(roll = Math.random()) {
  return roll < BOMB_DEFUSE_CHANCE;
}

/** 拆弹成功后随机指定其他参与者；没有其他有效目标时由拆弹者承担。 */
export function pickExplosionTarget(players, defuserId, rng = Math.random) {
  const others = players.filter(id => id !== defuserId);
  if (!others.length) return defuserId;
  return others[Math.floor(rng() * others.length)];
}

export function formatDuration(seconds) {
  return `${Math.max(0, Math.round(seconds))} 秒`;
}

/** 赛后战报文案（Markdown）。标题「💥 BOOOOOOOM！！」由 Embed 提供。 */
export function buildBombReport({ kind, holderId, defuserId, targetId, passes, durationSeconds, finalHolderId, mutedMinutes, pointsText = '' }) {
  const lines = [];
  if (kind === 'natural') {
    lines.push(`很遗憾，炸弹最终选择了 <@${holderId}>。`, '', `奖励：禁言 ${mutedMinutes} 分钟。`);
  } else if (kind === 'defuse_fail') {
    lines.push(`💥 拆弹失败！<@${defuserId}> 被当场炸飞。`, '', `奖励：禁言 ${mutedMinutes} 分钟。`);
  } else {
    lines.push(`🛠️ 拆弹成功！<@${defuserId}> 指定 <@${targetId}> 为爆炸目标。`, '', `奖励：禁言 ${mutedMinutes} 分钟。`);
  }
  lines.push('', '本局统计', `• 总传递次数：${passes} 次`, `• 本局持续时间：${formatDuration(durationSeconds)}`, `• 最终持有者：<@${finalHolderId}>`);
  if (pointsText) lines.push('', pointsText);
  return lines.join('\n');
}
