// 回合倒计时的时间计算（纯函数，方便测试）。
// 之前的 bug：先设 deadline = now + turnSeconds*1000，又用 turnSeconds*1000 - (deadline - now) 算延迟，
// 结果恒为 0，被 Math.max(5000, ...) 兜底成 5 秒，导致倒计时还没到就自动开枪。
export const REMINDER_SECONDS = 10;

export function turnTiming(now, turnSeconds) {
  const deadline = now + turnSeconds * 1000;
  return {
    deadline,
    fireDelayMs: deadline - now,
    // 回合秒数不大于提醒提前量时不安排提醒
    reminderDelayMs: turnSeconds > REMINDER_SECONDS ? deadline - now - REMINDER_SECONDS * 1000 : null,
  };
}
