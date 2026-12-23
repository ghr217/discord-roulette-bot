// 传炸弹：纯规则逻辑（不依赖 discord.js），方便单元测试。
export const BOMB_MIN_PLAYERS = 3;
export const BOMB_MAX_PLAYERS = 8;
export const BOMB_LOBBY_SECONDS = 120;
export const BOMB_MIN_FUSE_SECONDS = 90;
export const BOMB_MAX_FUSE_SECONDS = 150;
export const BOMB_DEFUSE_CHANCE = 0.5;
export const BOMB_TARGET_SECONDS = 30;
export const BOMB_MUTE_MINUTES = 2; // 服务器未配置「禁言分钟」时的兜底值
export const BOMB_WIN_POINTS = 10;

/** 传炸弹的所有禁言统一跟随服务器的「禁言分钟」配置（1–1440），无效时用兜底值。 */
export function resolveBombMuteMinutes(config) {
  const value = Number(config?.timeoutMinutes);
  if (!Number.isFinite(value) || value < 1) return BOMB_MUTE_MINUTES;
  return Math.min(1440, Math.floor(value));
}

// 传炸弹的趣味文案池：{name} 占位符最终替换为 @ 提及或数字。
export const BOMB_FLAVORS = {
  lobby: [
    '💣 <@{hostId}> 在角落里捡到了一颗来历不明的炸弹！',
    '💣 <@{hostId}> 发现了一个滴答作响的神秘盒子，上面贴着一张纸条：「赠品，请勿退货」。',
    '🧨 <@{hostId}> 收到一份没有署名的快递——一拆开就听见滴答声。',
    '💣 <@{hostId}> 今天出门没看黄历，一脚踢到了一颗正在倒计时的炸弹。',
    '🚨 <@{hostId}> 在频道里放下了一颗炸弹，并露出了看热闹不嫌事大的笑容。',
    '💣 一颗来历不明的炸弹滚进了频道，<@{hostId}> 第一个发现了它。',
  ],
  join: [
    '🙋 <@{userId}> 举手入局：这么大的热闹，怎么能少了我。',
    '👀 <@{userId}> 探头进来，看到炸弹后不仅没跑，还加入了对局。',
    '🤝 <@{userId}> 拍了拍胸口：「放心，我抗炸。」然后入局了。',
    '🚶 <@{userId}> 迈着六亲不认的步伐走进了炸弹局。',
    '🍿 <@{userId}> 搬好小板凳，带着瓜子加入了炸弹局。',
    '😎 <@{userId}> 自信入局：「炸弹嘛，传出去就好了。」',
  ],
  start: [
    '💣 炸弹局开始！{count} 名参与者已就位，炸弹悄悄落到了 <@{holderId}> 手里。',
    '🔔 滴答、滴答……{count} 个人围成一圈，炸弹精准滚到了 <@{holderId}> 脚边。',
    '🎲 命运抽签结束：{count} 人之中，<@{holderId}> 荣幸地成为了第一任持有者。',
    '💣 引信已点燃！{count} 个人里，运气「最好」的是 <@{holderId}>。',
    '😱 <@{holderId}> 低头一看：不知道什么时候，手里多了一颗炸弹。（本局 {count} 人）',
    '🤲 炸弹在 {count} 个人手里跳了一圈，最后稳稳停在了 <@{holderId}> 手中。',
    '📦 {count} 名参与者已就位，快递员把炸弹派送给了 <@{holderId}>，并注明「易碎品」。',
    '🔴 开局！{count} 人的命运被一颗炸弹串在了一起，第一棒是 <@{holderId}>。',
  ],
  pass: [
    '😋 <@{from}> 想了想，还是觉得好东西应该和 <@{to}> 分享。',
    '🏃 <@{from}> 一个箭步冲上去，把炸弹塞进 <@{to}> 怀里就光速撤退。',
    '🎁 <@{from}> 给 <@{to}> 送了一份会滴答响的礼物，还贴心地说了句「不用谢」。',
    '🤔 <@{from}> 端详了炸弹半天，得出结论：<@{to}> 看起来更适合拿着它。',
    '😇 <@{from}> 一脸真诚地把炸弹递给 <@{to}>：「帮我拿一下，就一下。」',
    '🎯 <@{from}> 瞄准目标，把炸弹抛给了 <@{to}>，姿势十分帅气。',
    '🍬 <@{from}> 说炸弹是糖果做的，<@{to}> 将信将疑地接了过去。',
    '🏓 <@{from}> 把炸弹当乒乓球打了出去，<@{to}> 被迫接球。',
    '🫶 <@{from}> 想起「有福同享」的老话，于是把炸弹传给了 <@{to}>。',
    '😈 <@{from}> 露出了反派般的笑容，把炸弹塞到了 <@{to}> 手里。',
    '🔥 <@{from}> 觉得这颗炸弹在 <@{to}> 手里会更有前途。',
    '🎤 <@{from}> 将炸弹递到 <@{to}> 面前：「接下来，舞台交给你。」',
  ],
  defuseAnnounce: [
    '🛠️ <@{defuserId}> 拆弹成功！滴答声停了，现在轮到你选倒霉蛋了。',
    '✂️ 拆弹成功！<@{defuserId}> 剪对了线，松了口气——然后露出了不怀好意的笑容。',
    '😮‍💨 拆弹成功！<@{defuserId}> 成功拆掉了引信，并把选择权握在了自己手里。',
    '🧠 冷静、精准、手不抖——<@{defuserId}> 拆弹成功！',
    '🎉 拆弹成功！<@{defuserId}> 暂时安全了，但有人要倒大霉了。',
    '🔧 <@{defuserId}> 拆弹成功！拧下最后一颗螺丝，炸弹安静了下来。现在，该指定目标了。',
  ],
  explode: [
    '很遗憾，炸弹最终选择了 <@{holderId}>。',
    '💥 滴答声停了——<@{holderId}> 手里的炸弹用一声巨响结束了本局演出。',
    '💥 引信燃尽，<@{holderId}> 成为了本局离爆炸最近的人（物理意义上）。',
    '🧨 轰！<@{holderId}> 还没来得及把炸弹传出去，它就先一步「开香槟」了。',
    '⏰ 时间到！炸弹准时在 <@{holderId}> 手里响了起来。',
    '🎆 一声巨响之后，全场只有 <@{holderId}> 还保持着抱炸弹的姿势。',
    '💣 炸弹完成了它的使命，<@{holderId}> 成为了那个「幸运儿」。',
    '😵 <@{holderId}> 低头看着手里的炸弹：「不是，怎么还在我这儿？」——然后它就炸了。',
  ],
  defuseFail: [
    '💥 拆弹失败！<@{defuserId}> 被当场炸飞。',
    '✂️ 拆弹失败！<@{defuserId}> 剪错了线，炸弹当场给他上了一课。',
    '💥 「剪红线还是蓝线？」——<@{defuserId}> 选错了，拆弹失败！',
    '🧨 拆弹失败！<@{defuserId}> 的手速没能快过引信，轰！',
    '😱 拆弹失败！<@{defuserId}> 刚拧开外壳，炸弹就迫不及待地响了。',
    '💣 拆弹失败！<@{defuserId}> 研究了半天，炸弹却先没了耐心。',
    '🔧 拆弹失败！<@{defuserId}> 的工具箱里，显然少了一把关键的工具。',
    '💥 倒计时归零，拆弹失败！<@{defuserId}> 被自己的操作送上了天。',
  ],
  defuseSuccess: [
    '🛠️ 拆弹成功！<@{defuserId}> 指定 <@{targetId}> 为爆炸目标。',
    '✂️ 拆弹成功！<@{defuserId}> 剪对了线，然后把「爆炸目标」的荣誉颁给了 <@{targetId}>。',
    '😇 <@{defuserId}> 拆弹成功，并善良地把「活下去」的机会留给了自己，把炸弹送给了 <@{targetId}>。',
    '🎯 拆弹成功！<@{defuserId}> 毫不犹豫地指向了 <@{targetId}>。',
    '🛠️ 拆弹成功！<@{defuserId}> 刚松一口气，就反手把 <@{targetId}> 送上了爆炸位。',
    '🎁 <@{defuserId}> 拆弹成功！随后给 <@{targetId}> 送上了一份「会响的大礼」。',
    '🔧 拆弹成功！<@{defuserId}> 救了自己一命，至于 <@{targetId}>……只能自求多福了。',
    '💥 拆弹成功！<@{defuserId}> 做出了选择：<@{targetId}>，就是你了！',
  ],
};

/** 从文案池随机抽一条并替换 {name} 占位符；未知类型返回空串。rng 可注入，便于测试。 */
export function bombFlavor(kind, vars = {}, rng = Math.random) {
  const pool = BOMB_FLAVORS[kind];
  if (!pool?.length) return '';
  const raw = Number(typeof rng === 'function' ? rng() : Math.random());
  const roll = Number.isFinite(raw) ? Math.min(0.999999, Math.max(0, raw)) : 0;
  const template = pool[Math.floor(roll * pool.length)];
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    const value = vars[key];
    return value === undefined || value === null ? `{${key}}` : String(value);
  });
}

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

/** 赛后战报文案（Markdown）。标题「💥 BOOOOOOOM！！」由 Embed 提供。rng 可注入，便于测试。 */
export function buildBombReport({ kind, holderId, defuserId, targetId, passes, durationSeconds, finalHolderId, mutedMinutes, pointsText = '', rng = Math.random }) {
  const lines = [];
  if (kind === 'natural') {
    lines.push(bombFlavor('explode', { holderId }, rng), '', `奖励：禁言 ${mutedMinutes} 分钟。`);
  } else if (kind === 'defuse_fail') {
    lines.push(bombFlavor('defuseFail', { defuserId }, rng), '', `奖励：禁言 ${mutedMinutes} 分钟。`);
  } else {
    lines.push(bombFlavor('defuseSuccess', { defuserId, targetId }, rng), '', `奖励：禁言 ${mutedMinutes} 分钟。`);
  }
  lines.push('', '本局统计', `• 总传递次数：${passes} 次`, `• 本局持续时间：${formatDuration(durationSeconds)}`, `• 最终持有者：<@${finalHolderId}>`);
  if (pointsText) lines.push('', pointsText);
  return lines.join('\n');
}
