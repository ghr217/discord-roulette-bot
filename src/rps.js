// 猜拳（石头剪刀布）单挑的纯规则逻辑，方便单独测试。
export const RPS_GESTURES = {
  rock: { label: '石头', emoji: '✊', beats: 'scissors' },
  paper: { label: '布', emoji: '✋', beats: 'rock' },
  scissors: { label: '剪刀', emoji: '✌️', beats: 'paper' },
};
export const RPS_WINS_NEEDED = 2;
export const RPS_MAX_ROUNDS = 7;

/**
 * 判定一轮结果。
 * picks: { [userId]: 'rock'|'paper'|'scissors' }（可能缺某一方）
 * 返回 { winnerId, loserId, tie, missing }；winnerId 为 null 表示平局或无人可判胜。
 */
export function judgeRpsRound(aId, bId, picks) {
  const missing = [aId, bId].filter(id => !picks[id]);
  if (missing.length === 2) return { winnerId: null, loserId: null, tie: true, missing };
  if (missing.length === 1) {
    const winnerId = picks[aId] ? aId : bId;
    return { winnerId, loserId: missing[0], tie: false, missing };
  }
  if (picks[aId] === picks[bId]) return { winnerId: null, loserId: null, tie: true, missing };
  if (RPS_GESTURES[picks[aId]].beats === picks[bId]) return { winnerId: aId, loserId: bId, tie: false, missing };
  return { winnerId: bId, loserId: aId, tie: false, missing };
}

/** 是否结束：有人先赢到 2 轮，或已打满 7 轮。 */
export function isRpsFinished(scores, round) {
  return Math.max(...Object.values(scores)) >= RPS_WINS_NEEDED || round >= RPS_MAX_ROUNDS;
}
