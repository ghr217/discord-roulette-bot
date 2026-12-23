import {
  Client, GatewayIntentBits, REST, Routes,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle,
  EmbedBuilder, PermissionFlagsBits, MessageFlags,
} from 'discord.js';
import store from './db.js';
import { THEMES, getTheme } from './themes.js';
import { RPS_GESTURES, RPS_WINS_NEEDED, RPS_MAX_ROUNDS, judgeRpsRound, isRpsFinished } from './rps.js';
import { buildCommands, VARIANTS } from './commands.js';
import { turnTiming } from './timing.js';
import {
  BOMB_MIN_PLAYERS, BOMB_MAX_PLAYERS, BOMB_LOBBY_SECONDS, BOMB_TARGET_SECONDS,
  BOMB_WIN_POINTS,
  rollFuseMs, pickInitialHolder, eligiblePassTargets, canDefuse, dangerLevel,
  resolveDefuse, pickExplosionTarget, buildBombReport, bombFlavor, resolveBombMuteMinutes,
} from './bomb.js';
import { LAST_WORDS_SECONDS, LAST_WORDS_MAX_LENGTH, sanitizeLastWords, lastWordsText, lastWordsLine } from './lastWords.js';

const token = process.env.DISCORD_TOKEN;
const clientId = process.env.DISCORD_CLIENT_ID;
const guildId = process.env.DISCORD_GUILD_ID;
if (!token || !clientId) throw new Error('DISCORD_TOKEN and DISCORD_CLIENT_ID are required');

const RPS_PENALTY_MINUTES = 3;
const RPS_WIN_POINTS = 10;
const REPO_URL = 'https://github.com/ghr217/discord-roulette-bot';
const RPS_ROUND_NAMES = ['', '一', '二', '三', '四', '五', '六', '七'];
const resolvingRps = new Set(); // game.id -> 正在结算本轮
const SUBCOMMAND_ALIASES = {
  duel: 'duel', '单挑': 'duel',
  group: 'group', '多人': 'group',
  join: 'join', '加入': 'join',
  predict: 'predict', '竞猜': 'predict',
  config: 'config', '配置': 'config',
  theme: 'theme', '皮肤': 'theme',
  settheme: 'settheme', '切换皮肤': 'settheme',
  points: 'points', '积分': 'points',
  leaderboard: 'leaderboard', '排行榜': 'leaderboard',
  help: 'help', '帮助': 'help',
};
const RPS_SUBCOMMAND_ALIASES = {
  challenge: 'challenge', '挑战': 'challenge',
  join: 'join', '加入': 'join',
  help: 'help', '帮助': 'help',
};
const BOMB_SUBCOMMAND_ALIASES = {
  start: 'start', '发起': 'start',
  join: 'join', '加入': 'join',
  help: 'help', '帮助': 'help',
};
const INT_OPTION_ALIASES = {
  timeout: 'timeoutMinutes', '禁言分钟': 'timeoutMinutes',
  max_players: 'maxPlayers', '人数上限': 'maxPlayers',
  turn_seconds: 'turnSeconds', '回合秒数': 'turnSeconds',
};
const MODE_LABELS = { duel: '单挑', group: '多人', rps: '猜拳', bomb: '传炸弹' };
const PREDICTION_POINTS = 8;
const MYSTERY_EFFECTS = ['safe', 'kick', 'reverse', 'double'];

const games = new Map(); // channelId -> active game (per-channel runtime state)
const gameById = new Map(); // game.id -> game
const turnTimers = new Map();
const reminderTimers = new Map();
const bombLevelTimers = new Map(); // game.id -> [Timer] 危险等级切换时刷新面板
const finishingBombs = new Set();
const resolvingBombs = new Set(); // game.id -> 正在处理拆弹等操作
const lastWordsTimers = new Map(); // game.id -> 遗言阶段超时定时器
const finalizingLastWords = new Set(); // game.id -> 正在执行遗言后的最终结算

function clearTurnTimer(game) {
  for (const map of [turnTimers, reminderTimers]) {
    const timer = map.get(game.id);
    if (timer) clearTimeout(timer);
    map.delete(game.id);
  }
  for (const timer of bombLevelTimers.get(game.id) ?? []) clearTimeout(timer);
  bombLevelTimers.delete(game.id);
  game.turnGeneration = (game.turnGeneration ?? 0) + 1;
  game.turnDeadline = null;
}

function scheduleTurn(game) {
  clearTurnTimer(game);
  const generation = game.turnGeneration;
  const c = game.config;
  const now = Date.now();
  const timing = turnTiming(now, c.turnSeconds);
  game.turnDeadline = timing.deadline;
  const timer = setTimeout(() => {
    if (games.get(game.channelId) !== game || !game.started || game.turnGeneration !== generation) return;
    const playerId = game.players[game.turn];
    resolveShot(game, playerId, null, true).catch(error => console.error('Automatic turn failed:', error));
  }, timing.fireDelayMs);
  timer.unref?.();
  turnTimers.set(game.id, timer);
  if (timing.reminderDelayMs !== null) {
    const reminder = setTimeout(() => {
      if (games.get(game.channelId) !== game || !game.started || game.turnGeneration !== generation || game.turnDeadline <= Date.now()) return;
      const playerId = game.players[game.turn];
      if (!playerId) return;
      // 提醒也发成带【扣动扳机】按钮的最新面板，避免玩家只看到提醒文字却找不到按钮。
      postLivePanel(game, { content: `🔔 提醒 <@${playerId}>：还剩约 10 秒自动扣动扳机，请尽快操作！` })
        .catch(error => console.error('[reminder] 发送提醒失败:', error.message));
    }, timing.reminderDelayMs);
    reminder.unref?.();
    reminderTimers.set(game.id, reminder);
  }
}

function scheduleRpsRound(game) {
  clearTurnTimer(game);
  const generation = game.turnGeneration;
  const round = game.rps.round;
  const delay = Math.max(5000, game.config.turnSeconds * 1000);
  game.turnDeadline = Date.now() + delay;
  const timer = setTimeout(() => {
    if (games.get(game.channelId) !== game || !game.started || game.mode !== 'rps' || game.turnGeneration !== generation) return;
    if (game.rps?.round !== round) return;
    resolveRpsRound(game, { automatic: true, round }).catch(error => console.error('[rps] 自动结算失败:', error));
  }, delay);
  timer.unref?.();
  turnTimers.set(game.id, timer);
}

function scheduleExpiry(game, message) {
  clearTimeout(game.expiry);
  game.expiresAt = Date.now() + game.config.joinSeconds * 1000;
  game.expiry = setTimeout(async () => {
    if (games.get(game.channelId) !== game || game.started || game.accepted) return;
    await finishGame(game, { reason: 'expiry', message });
  }, game.config.joinSeconds * 1000);
  game.expiry.unref?.();
}

function clearExpiry(game) {
  clearTimeout(game.expiry);
  game.expiresAt = null;
}

function scheduleBombLobby(game) {
  clearTimeout(game.expiry);
  const delay = Math.max(0, (game.expiresAt ?? Date.now()) - Date.now());
  game.expiry = setTimeout(async () => {
    if (games.get(game.channelId) !== game || game.started) return;
    try {
      if (game.players.length >= BOMB_MIN_PLAYERS) await startBomb(game);
      else await finishBombLobby(game);
    } catch (error) { console.error('[bomb] 大厅计时器处理失败:', error); }
  }, delay);
  game.expiry.unref?.();
}

const BOMB_TICK_MS = 5000; // 危险等级灯的刷新间隔

function scheduleBombExplosion(game) {
  clearTurnTimer(game);
  const generation = game.turnGeneration;
  const b = game.bomb;
  const now = Date.now();
  const remaining = b.explodeAt - now;
  const fire = () => {
    if (games.get(game.channelId) !== game || !game.started || game.turnGeneration !== generation) return;
    if (game.bomb.phase !== 'playing') return;
    finishBomb(game, { kind: 'natural', mutedId: game.bomb.holderId })
      .catch(error => console.error('[bomb] 爆炸结算失败:', error));
  };
  if (remaining <= 0) { fire(); return; }
  const timer = setTimeout(fire, remaining);
  timer.unref?.();
  turnTimers.set(game.id, timer);
  // 每 5 秒刷新一次面板，让危险等级灯（🟢→🟡→🔴）随时间实时变化；不显示准确剩余时间。
  const tick = () => {
    if (games.get(game.channelId) !== game || game.turnGeneration !== generation || game.bomb.phase !== 'playing') return;
    refresh(game).catch(error => console.error('[bomb] 刷新面板失败:', error));
    const left = game.bomb.explodeAt - Date.now();
    if (left > 0) {
      const next = setTimeout(tick, Math.min(BOMB_TICK_MS, left));
      next.unref?.();
      bombLevelTimers.set(game.id, [next]);
    }
  };
  const firstTick = setTimeout(tick, Math.min(BOMB_TICK_MS, remaining));
  firstTick.unref?.();
  bombLevelTimers.set(game.id, [firstTick]);
}

function scheduleBombTargeting(game) {
  clearTurnTimer(game);
  const generation = game.turnGeneration;
  const delay = Math.max(0, game.bomb.targeting.deadline - Date.now());
  const timer = setTimeout(() => {
    if (games.get(game.channelId) !== game || game.turnGeneration !== generation || game.bomb.phase !== 'targeting') return;
    const defuserId = game.bomb.targeting.defuserId;
    const targetId = pickExplosionTarget(game.players, defuserId);
    finishBomb(game, { kind: 'defuse_success', defuserId, targetId, mutedId: targetId })
      .catch(error => console.error('[bomb] 指定目标超时结算失败:', error));
  }, delay);
  timer.unref?.();
  turnTimers.set(game.id, timer);
}

// --- 命令定义 ---
const commands = buildCommands();

async function register() {
  const rest = new REST({ version: '10' }).setToken(token);
  if (guildId) await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: commands });
  else await rest.put(Routes.applicationCommands(clientId), { body: commands });
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

// --- 工具 ---
const capacity = (game) => {
  const players = Math.max(2, game.players.length);
  return (2 * players + 2) * (game.variant === 'crazy' ? 2 : 1);
};
const shots = (game) => {
  const players = Math.max(2, game.players.length);
  const base = Math.max(1, Math.floor((2 * players + 2) / 6));
  return game.variant === 'crazy' ? Math.min(capacity(game) - 1, base * 2) : base;
};
const themeOf = profile => getTheme(profile?.themeId);

async function getChannel(game) {
  const channel = await client.channels.fetch(game.channelId);
  if (!channel?.isTextBased()) throw new Error('Game channel unavailable');
  return channel;
}

async function getGameMessage(game) {
  const channel = await getChannel(game);
  return channel.messages.fetch(game.messageId);
}

async function editGameMessage(game, payload) {
  try {
    const message = await getGameMessage(game);
    await message.edit(payload);
  } catch (error) {
    console.error('[message] 编辑游戏面板失败:', error.message);
  }
}

async function checkPenalty(userId) {
  const until = (await store.getProfile(userId)).penaltyUntil;
  return until > Date.now();
}

// 统一执行禁言，并把失败原因说清楚。
// 注意：光有「超时成员」权限不够，Bot 的最高身份组还必须高于对方的最高身份组。
async function timeoutMember(guildId, userId, minutes, reason) {
  try {
    const guild = client.guilds.cache.get(guildId) ?? await client.guilds.fetch(guildId);
    const member = await guild.members.fetch(userId);
    const me = guild.members.me ?? await guild.members.fetchMe();
    if (member.id === guild.ownerId) return '⚠️ 无法禁言：对方是服务器所有者。';
    if (member.permissions.has(PermissionFlagsBits.Administrator)) return '⚠️ 无法禁言：对方是权区。';
    if (!me.permissions.has(PermissionFlagsBits.ModerateMembers)) return '⚠️ 无法禁言：Bot 缺少「超时成员（Moderate Members）」权限。';
    if (me.roles.highest.comparePositionTo(member.roles.highest) <= 0) {
      return `⚠️ 无法禁言：Bot 的最高身份组「${me.roles.highest.name}」（位置 ${me.roles.highest.position}）必须高于对方的最高身份组「${member.roles.highest.name}」（位置 ${member.roles.highest.position}）。请管理员在「服务器设置 → 身份组」中把 Bot 的身份组拖到对方之上。`;
    }
    await member.timeout(minutes * 60000, reason);
    return `已禁言 ${minutes} 分钟。`;
  } catch (error) {
    console.error('[timeout] 执行禁言失败:', error?.code, error?.message);
    return `⚠️ 禁言失败（Discord 错误 ${error?.code ?? '未知'}），请检查 Bot 的「超时成员」权限和身份组层级。`;
  }
}

function registerGame(game) {
  games.set(game.channelId, game);
  gameById.set(game.id, game);
}

function unregisterGame(game) {
  clearTurnTimer(game);
  clearTimeout(game.expiry);
  const lastWordsTimer = lastWordsTimers.get(game.id);
  if (lastWordsTimer) clearTimeout(lastWordsTimer);
  lastWordsTimers.delete(game.id);
  if (games.get(game.channelId) === game) games.delete(game.channelId);
  if (gameById.get(game.id) === game) gameById.delete(game.id);
}

function controls(game) {
  const row = new ActionRowBuilder();
  if (game.started && game.mode !== 'rps') {
    return row.addComponents(
      new ButtonBuilder().setCustomId(`roulette_pull|${game.id}`).setLabel('扣动扳机').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`roulette_predict|${game.id}`).setLabel('观众竞猜').setStyle(ButtonStyle.Secondary),
    );
  }
  if (game.mode === 'duel') {
    if (game.open) {
      return row.addComponents(
        new ButtonBuilder().setCustomId(`roulette_accept|${game.id}`).setLabel('接受单挑').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`roulette_predict|${game.id}`).setLabel('观众竞猜').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`roulette_cancel|${game.id}`).setLabel('取消邀请').setStyle(ButtonStyle.Secondary),
      );
    }
    return row.addComponents(
      new ButtonBuilder().setCustomId(`roulette_accept|${game.id}`).setLabel('接受挑战').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`roulette_predict|${game.id}`).setLabel('观众竞猜').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`roulette_cancel|${game.id}`).setLabel('取消邀请').setStyle(ButtonStyle.Secondary),
    );
  }
  if (game.mode === 'rps') {
    return row.addComponents(
      new ButtonBuilder().setCustomId(`roulette_accept|${game.id}`).setLabel(game.open ? '接受猜拳' : '接受挑战').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`roulette_cancel|${game.id}`).setLabel('取消邀请').setStyle(ButtonStyle.Secondary),
    );
  }
  return row.addComponents(
    new ButtonBuilder().setCustomId(`roulette_join|${game.id}`).setLabel('加入桌子').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`roulette_start|${game.id}`).setLabel('开始游戏').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`roulette_predict|${game.id}`).setLabel('观众竞猜').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`roulette_cancel|${game.id}`).setLabel('取消桌子').setStyle(ButtonStyle.Secondary),
  );
}

function render(game, profiles, predictions = [], note = '') {
  const c = game.config;
  const t = themeOf(profiles.get(game.hostId));
  const variant = VARIANTS[game.variant] ?? VARIANTS.normal;
  const turnId = game.players[game.turn];
  const total = capacity(game);
  const bullets = shots(game);
  const leftChambers = Math.max(0, total - game.pulls);
  const leftBullets = leftChambers > 0 ? Math.min(leftChambers, Math.max(1, bullets - game.pulls)) : 0;
  const maxPlayers = game.mode === 'group' ? c.maxPlayers : 2;
  const lines = [
    `玩家（${game.players.length}/${maxPlayers}）：${game.players.map(p => `<@${p}>`).join('、') || '暂无'}`,
    `模式：${MODE_LABELS[game.mode] ?? game.mode} · ${variant.emoji} ${variant.label}（${variant.desc}）`,
    `弹仓：共 ${total} 格，其中 ${bullets} 格会爆响｜剩余 ${leftChambers} 格（含爆响 ${leftBullets} 格）｜已开枪 ${game.pulls}`,
    `方向：${game.direction === -1 ? '🔄 逆向' : '➡️ 正向'}`,
  ];
  if (!game.started && game.mode === 'duel') {
    const deadline = game.expiresAt ? `（<t:${Math.floor(game.expiresAt / 1000)}:R> 后邀请失效）` : '';
    lines.push(game.open
      ? `状态：⚔️ 开放单挑，等待任意一人点击下方【接受单挑】成为对手${deadline}`
      : `状态：⏳ 等待 <@${game.opponentId}> 点击下方【接受挑战】${deadline}`);
  } else if (!game.started) {
    const need = Math.max(0, 3 - game.players.length);
    lines.push(need > 0
      ? `状态：🪑 等待加入，还差 ${need} 人才能开始（至少 3 人）`
      : `状态：✅ 已满 3 人，<@${game.hostId}> 可点击下方【开始游戏】`);
  } else if (turnId) {
    lines.push(`状态：🎮 进行中，轮到 <@${turnId}> 点击下方【扣动扳机】`);
    if (game.turnDeadline) {
      lines.push(`⏳ 本回合自动扣动扳机：<t:${Math.floor(game.turnDeadline / 1000)}:R>（到时仍按弹仓结果判定）`);
    }
  }
  if (predictions.length) {
    const grouped = new Map();
    for (const p of predictions) {
      if (!grouped.has(p.target_id)) grouped.set(p.target_id, []);
      grouped.get(p.target_id).push(`<@${p.user_id}>`);
    }
    lines.push(`🔮 观众竞猜（${predictions.length} 人，猜中 +${PREDICTION_POINTS} 积分，每位玩家只能被押注一次）：`);
    for (const [targetId, users] of grouped) lines.push(`  <@${targetId}> ← ${users.join('、')}`);
  }
  lines.push('', `规则：每回合由当前玩家点击【扣动扳机】；中弹者出局并被禁言 **${c.timeoutMinutes} 分钟**。`);
  if (note) lines.push('', note);
  const footer = game.started
    ? `${t.footer} · 轮到当前玩家扣动扳机`
    : game.mode === 'duel'
      ? `${t.footer} · ${game.open ? '开放单挑，等待任意对手' : '等待被挑战者接受'}`
      : `${t.footer} · 等待玩家加入`;
  return new EmbedBuilder()
    .setTitle(`${t.emoji} 俄罗斯轮盘 · ${t.label}`)
    .setColor(t.color)
    .setDescription(lines.join('\n'))
    .setFooter({ text: footer });
}

function pullControls(game) {
  if (game.mode === 'rps') return rpsControls(game);
  if (game.mode === 'bomb') return bombControls(game);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`roulette_pull|${game.id}`).setLabel('扣动扳机').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`roulette_predict|${game.id}`).setLabel('观众竞猜').setStyle(ButtonStyle.Secondary),
  );
  return row;
}

function bombControls(game) {
  const b = game.bomb;
  if (b.phase === 'lobby') {
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`bomb_join|${game.id}`).setLabel('🙋 加入炸弹局').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`bomb_cancel|${game.id}`).setLabel('取消').setStyle(ButtonStyle.Secondary),
    );
  }
  if (b.phase === 'targeting') {
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`bomb_pick_target|${game.id}`).setLabel('🎯 选择爆炸目标').setStyle(ButtonStyle.Danger),
    );
  }
  const buttons = [
    new ButtonBuilder().setCustomId(`bomb_pass|${game.id}`).setLabel('💣 传炸弹').setStyle(ButtonStyle.Danger),
  ];
  if (canDefuse(b.holdCounts, b.holderId)) {
    buttons.push(new ButtonBuilder().setCustomId(`bomb_defuse|${game.id}`).setLabel('🛠️ 拆弹（成功率 50%）').setStyle(ButtonStyle.Success));
  }
  return new ActionRowBuilder().addComponents(...buttons);
}

function bombRemainingMs(game) {
  const b = game.bomb;
  if (b.phase === 'playing') return Math.max(0, b.explodeAt - Date.now());
  if (b.phase === 'targeting') return 0;
  return b.fuseMs;
}

function renderBomb(game, profiles, note = '') {
  const t = themeOf(profiles.get(game.hostId));
  const b = game.bomb;
  const muteMinutes = resolveBombMuteMinutes(game.config);
  const lines = [
    `**游戏规则**`,
    '• 本游戏为自愿参加',
    `• 最少 ${BOMB_MIN_PLAYERS} 人，最多 ${BOMB_MAX_PLAYERS} 人`,
    `• 满 ${BOMB_MAX_PLAYERS} 人立即开始`,
    `• 未满 ${BOMB_MAX_PLAYERS} 人将在 ${BOMB_LOBBY_SECONDS / 60} 分钟后尝试开始`,
    '• 开局后炸弹会随机出现在一名玩家手中',
    `• 炸弹最多撑 150 秒；爆炸时持有炸弹的人将被 **禁言 ${muteMinutes} 分钟**`,
    '• 面板上的 🟢🟡🔴 是危险等级提示，不会显示准确剩余时间',
    '• 拿到炸弹的人可以把它传给其他参与者',
    '• 但不能把炸弹原路传回上一位持有者',
    '• 本局第一次拿到炸弹时拆弹尚未解锁',
    '• 第二次及以后拿到，永久解锁拆弹（成功率 50%）',
    `• 拆弹失败会当场爆炸，拆弹者被 **禁言 ${muteMinutes} 分钟**`,
    `• 拆弹成功可在 ${BOMB_TARGET_SECONDS} 秒内指定其他参与者；目标会立刻爆炸并被 **禁言 ${muteMinutes} 分钟**`,
    '• 超时未指定则随机选择目标；没有其他有效目标时由拆弹者承担',
    `• 被炸的人不扣积分；其余幸存者每人 **+${BOMB_WIN_POINTS} 积分**`,
    '',
    `当前人数：${game.players.length} / ${BOMB_MAX_PLAYERS}`,
  ];
  if (b.phase === 'lobby') {
    lines.push(`⏳ 预计开始：<t:${Math.floor(game.expiresAt / 1000)}:R>（满 ${BOMB_MAX_PLAYERS} 人立即开始）`);
    lines.push('', `参与者：${game.players.map(p => `<@${p}>`).join('、') || '暂无'}`);
    lines.push('点击下方【🙋 加入炸弹局】或使用 `/传炸弹 加入` 加入。');
  } else if (b.phase === 'playing') {
    const level = dangerLevel(bombRemainingMs(game), b.fuseMs);
    lines.push('', `当前持有者：<@${b.holderId}>`, `已传递：${b.passes} 次`, `危险等级：${level.emoji} ${level.label}（每 5 秒自动更新）`);
    lines.push('', `只有当前持有者可以操作：点击【💣 传炸弹】选择下一位，或${canDefuse(b.holdCounts, b.holderId) ? '点击【🛠️ 拆弹】尝试拆除' : '等待第二次拿到炸弹后解锁拆弹'}。`);
  } else if (b.phase === 'targeting') {
    const until = Math.floor(b.targeting.deadline / 1000);
    lines.push('', `🛠️ 拆弹成功！<@${b.targeting.defuserId}> 请在 <t:${until}:R> 前点击【🎯 选择爆炸目标】指定一名其他参与者。`);
    lines.push('超时未指定则随机选择目标。');
  }
  if (note) lines.push('', note);
  return new EmbedBuilder()
    .setTitle('💣 有人捡到了一颗来历不明的炸弹')
    .setColor(t.color)
    .setDescription(lines.join('\n'))
    .setFooter({ text: `${t.footer} · 传炸弹` });
}

const BOMB_LEVEL_COLORS = { safe: 0x2ecc71, warn: 0xf1c40f, danger: 0xe74c3c };

// 传炸弹“最新弹窗”：精简版面板，红绿灯（颜色 + emoji）随危险等级实时变化，按钮也始终在这条最新消息上。
function renderBombLive(game, profiles, note = '') {
  const t = themeOf(profiles.get(game.hostId));
  const b = game.bomb;
  const lines = [];
  let color = t.color;
  let title = '💣 传炸弹';
  if (b.phase === 'lobby') {
    title = '💣 传炸弹 · 等待加入';
    lines.push(`当前人数：${game.players.length} / ${BOMB_MAX_PLAYERS}`);
    lines.push(`参与者：${game.players.map(p => `<@${p}>`).join('、')}`);
    lines.push(`⏳ 预计开始：<t:${Math.floor(game.expiresAt / 1000)}:R>（满 ${BOMB_MAX_PLAYERS} 人立即开始）`);
  } else if (b.phase === 'playing') {
    const level = dangerLevel(bombRemainingMs(game), b.fuseMs);
    title = `${level.emoji} 传炸弹 · 危险等级：${level.label}`;
    color = BOMB_LEVEL_COLORS[level.key] ?? t.color;
    lines.push(`危险等级：${level.emoji} ${level.label}`);
    lines.push(`当前持有者：<@${b.holderId}>`);
    lines.push(`已传递：${b.passes} 次`);
    lines.push(canDefuse(b.holdCounts, b.holderId) ? '🛠️ 拆弹已解锁（成功率 50%）' : '🔒 拆弹尚未解锁（第二次拿到炸弹后解锁）');
  } else {
    title = '🎯 传炸弹 · 选择爆炸目标';
    const until = Math.floor(b.targeting.deadline / 1000);
    lines.push(`🛠️ <@${b.targeting.defuserId}> 拆弹成功！`);
    lines.push(`请在 <t:${until}:R> 前点击【🎯 选择爆炸目标】指定一名其他参与者，超时则随机选择。`);
  }
  if (note) lines.push('', note);
  return new EmbedBuilder()
    .setTitle(title)
    .setColor(color)
    .setDescription(lines.join('\n'))
    .setFooter({ text: `${t.footer} · 传炸弹` });
}

function rpsControls(game) {
  return new ActionRowBuilder().addComponents(
    ...Object.entries(RPS_GESTURES).map(([id, g]) => new ButtonBuilder()
      .setCustomId(`roulette_rps_${id}|${game.id}`)
      .setLabel(`${g.emoji} ${g.label}`)
      .setStyle(ButtonStyle.Secondary)),
  );
}

function rpsScoreLine(game) {
  const [a, b] = game.players;
  return `<@${a}> ${game.rps.scores[a] ?? 0} : ${game.rps.scores[b] ?? 0} <@${b}>`;
}

function rpsWaiting(game) {
  return game.players.filter(id => !game.rps.picks[id]);
}

function rpsWaitingLine(game) {
  const waiting = rpsWaiting(game);
  if (!waiting.length) return '⏳ 双方已出拳，正在结算……';
  const deadline = game.turnDeadline ? `（<t:${Math.floor(game.turnDeadline / 1000)}:R> 后超时，未出拳者判负）` : '';
  return `⏳ 等待 ${waiting.map(id => `<@${id}>`).join('、')} 点击下方按钮出拳${deadline}。`;
}

function renderRps(game, profiles, note = '') {
  const c = game.config;
  const t = themeOf(profiles.get(game.hostId));
  const [a, b] = game.players;
  const lines = [
    `玩家（${game.players.length}/2）：${game.players.map(p => `<@${p}>`).join('、')}`,
    `模式：猜拳 ✊ 石头剪刀布 · 三局两胜（先赢 ${RPS_WINS_NEEDED} 轮获胜）｜最多 ${RPS_MAX_ROUNDS} 轮`,
    `当前比分：${rpsScoreLine(game)}｜已进行 ${game.rps.round} 轮`,
  ];
  if (!game.started) {
    const deadline = game.expiresAt ? `（<t:${Math.floor(game.expiresAt / 1000)}:R> 后邀请失效）` : '';
    lines.push(game.open
      ? `状态：✊ 开放猜拳，等待任意一人点击下方【接受猜拳】成为对手${deadline}`
      : `状态：⏳ 等待 <@${game.opponentId}> 点击下方【接受猜拳】${deadline}`);
  } else {
    lines.push(`状态：🎮 第 ${game.rps.round + 1} 轮进行中`);
    lines.push(rpsWaitingLine(game));
  }
  lines.push('', `规则：双方各自点击【✊ 石头】【✋ 布】【✌️ 剪刀】出拳，双方都出拳后公布结果；每轮三局两胜，先赢 ${RPS_WINS_NEEDED} 轮者获胜；${RPS_MAX_ROUNDS} 轮后仍平局则本局作废（不结算积分也不禁言）。胜者 **+${RPS_WIN_POINTS} 积分** 并记胜场，输家将被禁言 **${RPS_PENALTY_MINUTES} 分钟**。`);
  if (note) lines.push('', note);
  const footer = game.started
    ? `${t.footer} · 猜拳 · 第 ${game.rps.round + 1} 轮`
    : game.mode === 'rps'
      ? `${t.footer} · ${game.open ? '开放猜拳，等待任意对手' : '等待被挑战者接受'}`
      : t.footer;
  return new EmbedBuilder()
    .setTitle(`${t.emoji} 俄罗斯轮盘 · ${t.label} · ✊ 猜拳`)
    .setColor(t.color)
    .setDescription(lines.join('\n'))
    .setFooter({ text: footer });
}

async function refresh(game, note = '') {
  const [profiles, predictions] = await Promise.all([
    store.getProfiles(game.players),
    store.getPredictions(game.id),
  ]);
  if (game.mode === 'bomb') {
    await editGameMessage(game, { embeds: [renderBombLive(game, profiles, note)], components: [bombControls(game)] });
    return;
  }
  const embed = game.mode === 'rps' ? renderRps(game, profiles, note) : render(game, profiles, predictions, note);
  await editGameMessage(game, { embeds: [embed], components: [game.started ? pullControls(game) : controls(game)] });
}

// 面板更新只有点开消息的人能看到；回合切换、开局、等待接受等关键节点额外发一条带 @ 的频道提示。
async function announce(game, content, components = []) {
  try {
    const channel = await getChannel(game);
    return await channel.send({ content, components, allowedMentions: { parse: ['users'] } });
  } catch (error) {
    console.error('[announce] 发送提示失败:', error.message);
    return null;
  }
}

// 猜拳/传炸弹/轮盘：把最新发出的消息设为“当前操作面板”。
// 旧面板只保留内容、去掉按钮；后续定时刷新（红绿灯）会编辑这条最新消息，按钮也始终在最新消息上。
async function adoptLiveMessage(game, message) {
  const previousId = game.messageId;
  game.messageId = message.id;
  try { await persistGame(game); } catch (error) { console.error('[panel] 保存最新面板消息失败:', error.message); }
  if (!previousId || previousId === message.id) return;
  try {
    const channel = await getChannel(game);
    const old = await channel.messages.fetch(previousId).catch(() => null);
    if (old) await old.edit({ components: [] }).catch(() => {});
  } catch { /* 旧消息可能已被删除，忽略 */ }
}

// 发送一条“带按钮的最新面板消息”（猜拳/传炸弹/轮盘），成为后续刷新的目标。
async function postLivePanel(game, { content = '', note = '' } = {}) {
  try {
    const [profiles, predictions] = await Promise.all([store.getProfiles(game.players), store.getPredictions(game.id)]);
    let embed;
    let components;
    if (game.mode === 'bomb') {
      embed = renderBombLive(game, profiles, note);
      components = [bombControls(game)];
    } else if (game.mode === 'rps') {
      embed = renderRps(game, profiles, note);
      components = [game.started ? rpsControls(game) : controls(game)];
    } else {
      embed = render(game, profiles, predictions, note);
      components = [game.started ? pullControls(game) : controls(game)];
    }
    const payload = { embeds: [embed], components, allowedMentions: { parse: ['users'] } };
    if (content) payload.content = content;
    const channel = await getChannel(game);
    const message = await channel.send(payload);
    await adoptLiveMessage(game, message);
    return message;
  } catch (error) {
    console.error('[panel] 发送最新面板失败:', error.message);
    return null;
  }
}

function turnLine(game) {
  const nextId = game.players[game.turn];
  if (!nextId) return '';
  const deadline = game.turnDeadline ? `（<t:${Math.floor(game.turnDeadline / 1000)}:R> 后自动扣动扳机）` : '';
  return `👉 现在轮到 <@${nextId}>，请点击下方【扣动扳机】${deadline}。`;
}

async function announceTurn(game, intro) {
  // 把本轮操作面板直接发成频道最新消息，【扣动扳机】按钮就在当前消息下方。
  return postLivePanel(game, { content: `${intro}\n${turnLine(game)}` });
}

function lastWordsControls(gameId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`lastwords_open|${gameId}`).setLabel('📝 留下遗言').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`lastwords_skip|${gameId}`).setLabel('⏭️ 跳过').setStyle(ButtonStyle.Secondary),
  );
}

function lastWordsModal(gameId) {
  return new ModalBuilder()
    .setCustomId(`lastwords_modal|${gameId}`)
    .setTitle('留下你的遗言')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('words')
        .setLabel('临死前说一句（最多 120 字）')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(LAST_WORDS_MAX_LENGTH)
        .setPlaceholder('例：帮我告诉下一位，炸弹其实是甜的。'),
    ));
}

async function deleteLastWordsPrompt(game, pending) {
  if (!pending.promptMessageId) return;
  try {
    const channel = await getChannel(game);
    const message = await channel.messages.fetch(pending.promptMessageId).catch(() => null);
    if (message) await message.delete().catch(() => {});
  } catch { /* 提示消息可能已被删除 */ }
}

// 在最终战报之后，单独发一条遗言弹窗（没有遗言也显示「选择沉默离场」）。
async function sendLastWordsPanel(game, loserId, lastWords) {
  try {
    const theme = themeOf(await store.getProfile(game.hostId));
    const embed = new EmbedBuilder()
      .setTitle('💬 遗言')
      .setColor(theme.endColor)
      .setDescription(lastWordsText(loserId, lastWords));
    await getChannel(game).then(ch => ch.send({ embeds: [embed], allowedMentions: { parse: ['users'] } }));
  } catch (error) {
    console.error('[lastwords] 发送遗言弹窗失败:', error.message);
  }
}

// 游戏产生输家后，先锁定对局并开启 30 秒遗言阶段；遗言提交/跳过/超时后再进入最终结算。
async function beginLastWords(game, { mode, loserId, payload }) {
  if (game.pendingLastWords || finalizingLastWords.has(game.id)) return false;
  if (games.get(game.channelId) !== game && gameById.get(game.id) !== game) return false;
  clearTurnTimer(game);
  const deadlineAt = Date.now() + LAST_WORDS_SECONDS * 1000;
  game.pendingLastWords = { mode, loserId, deadlineAt, promptMessageId: null, payload };
  try {
    await persistGame(game);
  } catch (error) {
    delete game.pendingLastWords;
    throw error;
  }
  const theme = themeOf(await store.getProfile(game.hostId));
  const waitingEmbed = new EmbedBuilder()
    .setTitle('💬 等待遗言')
    .setColor(theme.endColor)
    .setDescription(`<@${loserId}> 已经出局。\n请在 <t:${Math.floor(deadlineAt / 1000)}:R> 前留下一句遗言；跳过或超时将按没有遗言结算。`);
  await editGameMessage(game, { embeds: [waitingEmbed], components: [] });
  try {
    const channel = await getChannel(game);
    const prompt = await channel.send({
      content: `💬 <@${loserId}> 你输了！在禁言前留一句遗言吧（${LAST_WORDS_SECONDS} 秒内点击下方按钮，超时按没有遗言结算）。`,
      components: [lastWordsControls(game.id)],
      allowedMentions: { parse: ['users'] },
    });
    if (prompt) {
      game.pendingLastWords.promptMessageId = prompt.id;
      await persistGame(game).catch(error => console.error('[lastwords] 保存遗言提示消息失败:', error.message));
    }
  } catch (error) {
    console.error('[lastwords] 发送遗言提示失败:', error.message);
  }
  const delay = Math.max(0, deadlineAt - Date.now());
  const timer = setTimeout(() => {
    finalizeLastWords(game, null)
      .catch(error => console.error('[lastwords] 超时结算失败:', error));
  }, delay);
  timer.unref?.();
  lastWordsTimers.set(game.id, timer);
  return true;
}

async function finalizeLastWords(game, lastWords) {
  if (finalizingLastWords.has(game.id)) return false;
  const pending = game.pendingLastWords;
  if (!pending) return false;
  finalizingLastWords.add(game.id);
  try {
    const timer = lastWordsTimers.get(game.id);
    if (timer) clearTimeout(timer);
    lastWordsTimers.delete(game.id);
    const words = lastWords ? sanitizeLastWords(lastWords) : '';
    if (pending.mode === 'roulette') {
      await finalizeRouletteLoss(game, { ...pending.payload, lastWords: words || null });
    } else if (pending.mode === 'rps') {
      await finalizeRps(game, { ...pending.payload, lastWords: words || null });
    } else if (pending.mode === 'bomb') {
      await finalizeBomb(game, { ...pending.payload, lastWords: words || null });
    }
    delete game.pendingLastWords;
    await deleteLastWordsPrompt(game, pending);
    return true;
  } finally {
    finalizingLastWords.delete(game.id);
  }
}

async function handleLastWordsButton(i, action, game) {
  if (!game?.pendingLastWords) return i.reply({ content: '遗言时间已结束，本局已经结算。', flags: MessageFlags.Ephemeral });
  if (finalizingLastWords.has(game.id)) return i.reply({ content: '本局正在结算，请稍候。', flags: MessageFlags.Ephemeral });
  if (i.user.id !== game.pendingLastWords.loserId) return i.reply({ content: '只有本局输家可以留遗言。', flags: MessageFlags.Ephemeral });
  if (action === 'lastwords_open') {
    await i.showModal(lastWordsModal(game.id));
    return;
  }
  if (action === 'lastwords_skip') {
    await i.deferUpdate();
    await finalizeLastWords(game, null);
  }
}

async function handleLastWordsModal(i) {
  const game = gameById.get(i.customId.slice('lastwords_modal|'.length));
  if (!game?.pendingLastWords) return i.reply({ content: '遗言时间已结束，本局已经结算。', flags: MessageFlags.Ephemeral });
  if (finalizingLastWords.has(game.id)) return i.reply({ content: '本局正在结算，请稍候。', flags: MessageFlags.Ephemeral });
  if (i.user.id !== game.pendingLastWords.loserId) return i.reply({ content: '只有本局输家可以留遗言。', flags: MessageFlags.Ephemeral });
  const lastWords = sanitizeLastWords(i.fields.getTextInputValue('words'));
  if (!lastWords) return i.reply({ content: '遗言不能为空，请重新点击【📝 留下遗言】。', flags: MessageFlags.Ephemeral });
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const finalized = await finalizeLastWords(game, lastWords);
  await i.editReply({ content: finalized ? '✅ 遗言已记录，本局已结算。' : '⏳ 本局正在结算，请稍候。' }).catch(() => {});
}

async function syncGamesFromStore() {
  const gamesData = await store.listGames();
  for (const data of gamesData) {
    if (!data?.id || !data?.channelId || games.has(data.channelId)) continue;
    try {
      let message = null;
      try { message = await getGameMessage(data); } catch { /* 面板可能已删除 */ }
      const game = {
        ...data,
        config: { ...(await store.getGuildConfig(data.guildId)), ...(data.config ?? {}) },
        turnGeneration: 0,
        turnDeadline: null,
      };
      if (game.pendingLastWords) {
        // 重启时遗言阶段无法继续交互，直接按没有遗言完成结算，确保积分/禁言不丢。
        registerGame(game);
        console.log(`[restore] 遗言阶段恢复 ${game.id}，按没有遗言结算。`);
        await finalizeLastWords(game, null);
        continue;
      }
      if (!message) {
        console.warn(`[restore] 牌桌 ${game.id} 的原始消息不可用，已清理。`);
        await store.deleteGame(game.id);
        continue;
      }
      registerGame(game);
      if (game.mode === 'rps') {
        if (!game.rps) game.rps = { round: 0, scores: {}, picks: {} };
        if (!game.rps.scores || typeof game.rps.scores !== 'object') game.rps.scores = {};
        if (!game.rps.picks || typeof game.rps.picks !== 'object') game.rps.picks = {};
        if (game.started) {
          if (!game.rps) game.rps = { round: 0, scores: {}, picks: {} };
          if (game.rps.picks && Object.keys(game.rps.picks).length) {
            // 重启后如果双方都已出拳但还没结算，立即结算，否则继续等待下一轮。
            const waiting = rpsWaiting(game);
            if (!waiting.length) await resolveRpsRound(game, { round: game.rps.round });
            else scheduleRpsRound(game);
          } else {
            scheduleRpsRound(game);
          }
          await refresh(game, '🔄 服务重启后已恢复猜拳对局。').catch(() => {});
        } else {
          const remaining = game.expiresAt ? game.expiresAt - Date.now() : game.config.joinSeconds * 1000;
          if (remaining <= 0) {
            await finishGame(game, { reason: 'expiry', message });
            continue;
          }
          game.expiresAt = Date.now() + remaining;
          clearTimeout(game.expiry);
          game.expiry = setTimeout(async () => {
            if (games.get(game.channelId) !== game || game.started || game.accepted) return;
            await finishGame(game, { reason: 'expiry', message });
          }, remaining);
          game.expiry.unref?.();
        }
        console.log(`[restore] 已恢复猜拳对局 ${game.id} (${game.started ? '进行中' : '等待中'})`);
        continue;
      }
      if (game.mode === 'bomb') {
        const b = game.bomb ?? {};
        b.phase = b.phase ?? 'lobby';
        b.holderId = b.holderId ?? null;
        b.previousHolderId = b.previousHolderId ?? null;
        b.holdCounts = b.holdCounts ?? {};
        b.passes = b.passes ?? 0;
        b.startedAt = b.startedAt ?? null;
        b.fuseMs = b.fuseMs ?? null;
        b.explodeAt = b.explodeAt ?? null;
        b.targeting = b.targeting ?? null;
        game.bomb = b;
        if (b.phase === 'lobby') {
          const deadline = game.expiresAt ?? (Date.now() + BOMB_LOBBY_SECONDS * 1000);
          if (deadline <= Date.now()) {
            if (game.players.length >= BOMB_MIN_PLAYERS) await startBomb(game);
            else await finishBombLobby(game);
            continue;
          }
          game.expiresAt = deadline;
          scheduleBombLobby(game);
        } else if (b.phase === 'playing') {
          scheduleBombExplosion(game);
        } else if (b.phase === 'targeting') {
          scheduleBombTargeting(game);
        }
        await refresh(game, '🔄 服务重启后已恢复传炸弹对局。').catch(() => {});
        console.log(`[restore] 已恢复传炸弹对局 ${game.id} (${b.phase})`);
        continue;
      }
      if (game.started) {
        if (game.turnDeadline == null || game.turnDeadline <= Date.now()) {
          game.turnDeadline = Date.now() + 10000;
        }
        scheduleTurn(game);
        await refresh(game, '🔄 服务重启后已恢复牌桌，继续当前回合。').catch(() => {});
      } else {
        const remaining = game.expiresAt ? game.expiresAt - Date.now() : game.config.joinSeconds * 1000;
        if (remaining <= 0) {
          await finishGame(game, { reason: 'expiry', message });
          continue;
        }
        game.expiresAt = Date.now() + remaining;
        clearTimeout(game.expiry);
        game.expiry = setTimeout(async () => {
          if (games.get(game.channelId) !== game || game.started || game.accepted) return;
          await finishGame(game, { reason: 'expiry', message });
        }, remaining);
        game.expiry.unref?.();
      }
      console.log(`[restore] 已恢复牌桌 ${game.id} (${game.started ? '进行中' : '等待中'})`);
    } catch (error) {
      console.error('[restore] 恢复牌桌失败:', error.message);
    }
  }
}

// 定时器、Interaction 等运行期字段不能序列化，落库前必须剔除。
function gameState(game) {
  const { expiry, lastInteraction, ...state } = game;
  return state;
}

// 关键动作先落库，再更新内存和面板，避免崩溃导致的超发/重复结算。
async function persistGame(game) {
  await store.saveGame(gameState(game));
  registerGame(game);
}

async function finishGame(game, { reason, message, note = '' }) {
  if (games.get(game.channelId) !== game && gameById.get(game.id) !== game) return;
  unregisterGame(game);
  await store.deleteGame(game.id);
  await store.clearPredictions(game.id);

  const embed = new EmbedBuilder()
    .setTitle(reason === 'expiry' ? '⌛ 邀请已结束' : '💥 本局结束')
    .setColor(themeOf(await store.getProfile(game.hostId)).endColor)
    .setDescription(reason === 'expiry' ? `${game.config.joinSeconds} 秒内未开始，邀请自动失效。` : note)
    .setFooter({ text: reason === 'expiry' ? '等待超时' : '赛后战报已记录' });

  if (message) {
    await message.edit({ embeds: [embed], components: [] }).catch(() => {});
  } else {
    await editGameMessage(game, { embeds: [embed], components: [] });
  }
}

// --- 交互入口 ---
client.once('ready', async () => {
  console.log(`Logged in as ${client.user.tag}`);
  try { await store.init(); await syncGamesFromStore(); }
  catch (error) { console.error('[startup] 恢复持久化状态失败:', error); }
});

client.on('interactionCreate', async i => {
  try {
    if (i.isChatInputCommand() && ['roulette', '轮盘'].includes(i.commandName)) {
      await handleCommand(i);
      return;
    }
    if (i.isChatInputCommand() && ['rps', '猜拳'].includes(i.commandName)) {
      await handleRpsCommand(i);
      return;
    }
    if (i.isChatInputCommand() && ['bomb', '传炸弹'].includes(i.commandName)) {
      await handleBombCommand(i);
      return;
    }
    if (i.isButton()) await handleButton(i);
    else if (i.isStringSelectMenu()) await handleSelect(i);
    else if (i.isModalSubmit() && i.customId.startsWith('lastwords_modal|')) await handleLastWordsModal(i);
  } catch (error) {
    console.error('[interaction] 处理失败:', error);
    const content = '⚠️ 处理指令时出错，请稍后重试。';
    if (i.deferred || i.replied) await i.followUp({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    else await i.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
  }
});

async function handleCommand(i) {
  const rawSub = i.options.getSubcommand();
  const sub = SUBCOMMAND_ALIASES[rawSub] ?? rawSub;
  const optionOf = type => i.options.data.find(o => o.type === type)?.name;

  if (sub === 'config') {
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return i.reply({ content: '只有服务器管理员可以修改配置。', flags: MessageFlags.Ephemeral });
    const patch = {};
    // Discord may return the localized option name in interaction data;
    // read both canonical and localized names explicitly instead of relying
    // only on the raw option type/name list.
    for (const [names, key] of [
      [['timeout', '禁言分钟'], 'timeoutMinutes'],
      [['max_players', '人数上限'], 'maxPlayers'],
      [['turn_seconds', '回合秒数'], 'turnSeconds'],
    ]) {
      for (const name of names) {
        const value = i.options.getInteger(name);
        if (value !== null && value !== undefined) {
          patch[key] = value;
          break;
        }
      }
    }
    if (!Object.keys(patch).length) {
      const current = await store.getGuildConfig(i.guildId);
      return i.reply({
        content: `当前配置：禁言 ${current.timeoutMinutes} 分钟（轮盘/传炸弹）｜人数上限 ${current.maxPlayers} 人｜回合倒计时 ${current.turnSeconds} 秒。\n请至少填写一个要修改的配置项。`,
        flags: MessageFlags.Ephemeral,
      });
    }
    const cfg = await store.saveGuildConfig(i.guildId, patch);
    const parts = [];
    if (patch.timeoutMinutes) parts.push(`禁言时长 ${cfg.timeoutMinutes} 分钟（轮盘/传炸弹）`);
    if (patch.maxPlayers) parts.push(`人数上限 ${cfg.maxPlayers} 人`);
    if (patch.turnSeconds) parts.push(`回合倒计时 ${cfg.turnSeconds} 秒`);
    return i.reply(`✅ 本服务器配置已更新：${parts.join('、')}。`);
  }

  if (sub === 'theme') {
    const profile = await store.getProfile(i.user.id);
    const embed = new EmbedBuilder().setTitle('🎨 免费主题皮肤').setColor(0x3498db)
      .setDescription(Object.values(THEMES).map(t => `${t.emoji} **${t.label}** — \`${t.id}\`${t.id === profile.themeId ? '（当前使用）' : ''}`).join('\n'))
      .setFooter({ text: '所有皮肤免费，使用 /轮盘 切换皮肤 选择' });
    return i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  }

  if (sub === 'settheme') {
    const name = optionOf(3) ?? 'theme';
    const themeId = i.options.getString(name);
    if (!THEMES[themeId]) return i.reply({ content: '无效的皮肤 ID，请使用 /轮盘 皮肤 查看可选皮肤。', flags: MessageFlags.Ephemeral });
    await store.setTheme(i.user.id, themeId);
    const t = THEMES[themeId];
    return i.reply(`✅ 已免费切换为 ${t.emoji} **${t.label}** 皮肤！`);
  }

  if (sub === 'points') {
    const user = i.options.getUser(optionOf(6) ?? 'user') ?? i.user;
    const p = await store.getProfile(user.id);
    const embed = new EmbedBuilder().setTitle(`📊 ${user.username} 的积分`).setColor(0x2ecc71)
      .setDescription(`积分：**${p.points}**\n胜场：${p.wins}｜负场：${p.losses}\n当前连胜：${p.streak}｜最高连胜：${p.bestStreak}\n皮肤：${themeOf(p).emoji} ${themeOf(p).label}\n惩罚状态：${p.penaltyUntil > Date.now() ? `⛔ 至 <t:${Math.floor(p.penaltyUntil / 1000)}:R>` : '✅ 正常'}`)
      .setFooter({ text: store.enabled ? 'PostgreSQL 持久化' : '内存模式（重启后丢失）' });
    return i.reply({ embeds: [embed] });
  }

  if (sub === 'leaderboard') {
    const rows = await store.leaderboard(i.guildId, 10);
    if (!rows.length) return i.reply({ content: '本服务器还没有积分记录，先开一局吧！', flags: MessageFlags.Ephemeral });
    const lines = rows.map((r, index) => {
      const points = r.points ?? 0;
      return `${index + 1}. <@${r.user_id}> — **${points}** 分（胜 ${r.wins ?? 0} / 负 ${r.losses ?? 0}）`;
    });
    return i.reply({ embeds: [new EmbedBuilder().setTitle('🏆 本服务器积分排行榜').setColor(0xf1c40f)
      .setDescription(lines.join('\n')).setFooter({ text: store.enabled ? 'PostgreSQL 持久化' : '内存模式（重启后丢失）' })] });
  }

  if (sub === 'help') {
    const embed = new EmbedBuilder().setTitle('📖 俄罗斯轮盘 · 玩法说明').setColor(0x3498db)
      .setDescription([
        '**单挑**',
        '1. `/轮盘 单挑 对手:@某人` 发起邀请。',
        '2. 被挑战者点击牌桌上的【接受挑战】，游戏立即开始。',
        '3. 想让大家都能应战：`/轮盘 单挑 开放加入:是`（不填对手），任何人点【接受单挑】或 `/轮盘 加入` 都能成为你的对手，先到先得。',
        '',
        '**多人**',
        '1. `/轮盘 多人` 创建牌桌（至少 3 人，默认上限 8 人）。',
        '2. 其他玩家点【加入桌子】或 `/轮盘 加入`。',
        '3. 满 3 人后，发起者点击【开始游戏】。',
        '',
        '**开始后**',
        '- 牌桌会 @ 当前玩家，只有轮到的玩家能点【扣动扳机】。',
        '- 空膛则轮到下一位；中弹出局，本局结束，中弹者按服务器「禁言分钟」配置禁言（默认 5 分钟）。',
        '- 每回合有倒计时（默认 60 秒），最后 10 秒会提醒，超时自动扣动扳机。',
        '- 观众可用【观众竞猜】押注谁会中弹，猜中 +8 积分。',
        `- 中弹的输家可以在禁言前点击【📝 留下遗言】说一句（${LAST_WORDS_SECONDS} 秒，最多 ${LAST_WORDS_MAX_LENGTH} 字），遗言会在战报下方单独显示。`,
        '',
        '✊ 猜拳是独立指令：使用 `/猜拳 帮助` 查看玩法。',
        '💣 传炸弹是独立指令：使用 `/传炸弹 帮助` 查看玩法。',
        '',
        `🔗 源码仓库：${REPO_URL}`,
      ].join('\n'))
      .setFooter({ text: '所有提示和回合变化都会在频道里 @ 对应玩家' });
    return i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  }

  if (sub === 'duel' || sub === 'group') {
    if (await checkPenalty(i.user.id)) return i.reply({ content: '⛔ 你仍在惩罚期间，不能参加娱乐游戏。', flags: MessageFlags.Ephemeral });
    if (games.has(i.channelId)) return i.reply({ content: '本频道已有进行中的对局，请等它结束。', flags: MessageFlags.Ephemeral });
    const opponent = sub === 'duel' ? i.options.getUser('opponent') : null;
    // i.options.data 里只有子命令本身，真正的选项在 i.options.getXxx() 解析后的值里。
    const open = sub === 'duel' && !opponent
      && (i.options.getBoolean('open') ?? i.options.getBoolean('开放加入') ?? false);
    if (sub === 'duel' && !opponent && !open) return i.reply({ content: '请选择挑战对象，或开启「开放加入」让任何人来当你的对手。', flags: MessageFlags.Ephemeral });
    if (opponent && opponent.id === i.user.id) return i.reply({ content: '不能挑战自己。', flags: MessageFlags.Ephemeral });
    if (opponent && await checkPenalty(opponent.id)) return i.reply({ content: '对方仍在惩罚期间，不能参加游戏。', flags: MessageFlags.Ephemeral });
    const rawVariant = i.options.getString(optionOf(3) ?? 'variant');
    const variant = rawVariant && VARIANTS[rawVariant] ? rawVariant : 'normal';
    await createInviteGame(i, { mode: sub, opponent, open, variant });
    return;
  }

  if (sub === 'join') {
    if (await checkPenalty(i.user.id)) return i.reply({ content: '⛔ 你仍在惩罚期间，不能参加娱乐游戏。', flags: MessageFlags.Ephemeral });
    const game = games.get(i.channelId);
    if (game?.mode === 'duel' && game.open) {
      return acceptDuel(i, game);
    }
    return join(i, game);
  }
  if (sub === 'predict') {
    const target = i.options.getUser(optionOf(6) ?? 'player');
    const game = games.get(i.channelId);
    if (!game) return i.reply({ content: '当前没有轮盘桌。', flags: MessageFlags.Ephemeral });
    if (game.pendingLastWords) return i.reply({ content: '本局正在等待遗言结算，请稍候。', flags: MessageFlags.Ephemeral });
    if (game.mode === 'bomb') return i.reply({ content: '传炸弹对局不支持观众竞猜。', flags: MessageFlags.Ephemeral });
    if (game.mode === 'rps') return i.reply({ content: '猜拳对局不支持观众竞猜。', flags: MessageFlags.Ephemeral });
    if (!target || !game.players.includes(target.id)) return i.reply({ content: '请选择本局牌桌上的玩家。', flags: MessageFlags.Ephemeral });
    if (target.id === i.user.id) return i.reply({ content: '观众不能竞猜自己，请选择其他玩家。', flags: MessageFlags.Ephemeral });
    const result = await store.addPrediction(game.id, game.guildId, i.user.id, target.id);
    if (result === 'taken') return i.reply({ content: '这位玩家已被其他观众押注，请换一位或使用牌桌上的「观众竞猜」按钮。', flags: MessageFlags.Ephemeral });
    if (result === 'already') return i.reply({ content: '你已经参与过竞猜了，可点击牌桌上的「观众竞猜」改选。', flags: MessageFlags.Ephemeral });
    game.lastInteraction = i;
    await refresh(game, `🔮 <@${i.user.id}> 押注 <@${target.id}> 会中弹！`);
    return i.reply({ content: `✅ 已押注 <@${target.id}>，猜中可获得 ${PREDICTION_POINTS} 积分！`, flags: MessageFlags.Ephemeral });
  }
}

// 创建邀请类对局（单挑 / 多人牌桌 / 猜拳挑战）：回复面板并落库、排定邀请过期、在频道发提示。
async function createInviteGame(i, { mode, opponent = null, open = false, variant = 'normal' }) {
  const config = await store.getGuildConfig(i.guildId);
  const game = {
    id: `${i.guildId}:${i.channelId}`,
    guildId: i.guildId, channelId: i.channelId, hostId: i.user.id,
    opponentId: opponent?.id ?? null, open, players: opponent ? [i.user.id, opponent.id] : [i.user.id],
    turn: 0, direction: 1, started: false, accepted: false, pulls: 0,
    mode, variant, config, lastEffect: null, history: [],
  };
  if (mode === 'rps') {
    game.rps = { round: 0, scores: {}, picks: {} };
    game.variant = 'rps';
  }
  const profiles = await store.getProfiles(game.players);
  const embed = mode === 'rps' ? renderRps(game, profiles) : render(game, profiles);
  const expires = `<t:${Math.floor((Date.now() + config.joinSeconds * 1000) / 1000)}:R>`;
  // 单挑/猜拳挑战只发这一条带头像面板的回复，@ 对手的文字也放在同一条里，不再额外发第二条邀请消息。
  let inviteContent = '';
  if (mode === 'rps') {
    inviteContent = open
      ? `✊ <@${game.hostId}> 发起了开放猜拳！任何想打的人都可以点击下方【接受猜拳】成为对手，先到先得（${expires} 前有效）。`
      : `✊ <@${game.hostId}> 向 <@${game.opponentId}> 发起了猜拳挑战！\n<@${game.opponentId}> 请点击下方【接受挑战】开始（${expires} 前有效）。`;
  } else if (mode === 'duel') {
    inviteContent = open
      ? `⚔️ <@${game.hostId}> 发起了开放单挑！任何想打的人都可以点击下方【接受单挑】成为对手，先到先得（${expires} 前有效）。`
      : `⚔️ <@${game.hostId}> 向 <@${game.opponentId}> 发起了单挑邀请！\n<@${game.opponentId}> 请点击下方【接受挑战】开始游戏（${expires} 前有效）。`;
  }
  const response = await i.reply({
    ...(inviteContent ? { content: inviteContent, allowedMentions: { parse: ['users'] } } : {}),
    embeds: [embed],
    components: [controls(game)],
    withResponse: true,
  });
  const message = response.resource.message;
  game.messageId = message.id;
  try { await persistGame(game); } catch (error) { unregisterGame(game); throw error; }
  scheduleExpiry(game, message);
  if (mode === 'group') {
    await announce(game, `🪑 <@${game.hostId}> 创建了多人牌桌，还差 ${Math.max(0, 3 - game.players.length)} 人才能开始。\n其他玩家请点击【加入桌子】；满 3 人后由发起者点击【开始游戏】。`);
  }
}

function rpsHelpEmbed() {
  return new EmbedBuilder().setTitle('✊ 猜拳 · 玩法说明').setColor(0x3498db)
    .setDescription([
      '**发起与接受**',
      '- 指定对手：`/猜拳 挑战 对手:@某人`，对方点击【接受挑战】开始。',
      '- 开放加入：`/猜拳 挑战 开放加入:是`（不填对手），任何人点击【接受猜拳】或执行 `/猜拳 加入` 都能应战，先到先得。',
      '',
      '**怎么出拳**',
      '- 开局后牌桌上有【✊ 石头】【✋ 布】【✌️ 剪刀】三个按钮，双方各自点击出拳。',
      '- 出拳是私密的：只有本人能看到自己出了什么，双方都出拳后才在频道公布本轮结果与当前比分。',
      '- 石头赢剪刀，剪刀赢布，布赢石头；相同为平局。',
      '',
      '**胜负与奖惩**',
      '- 三局两胜：先赢 2 轮者获胜；最多 7 轮仍平局则本局作废，不结算积分也不禁言。',
      '- 每轮有倒计时（沿用服务器配置的回合秒数），超时未出拳的一方判负；双方都未出拳则本轮无人得分。',
      `- 输家禁言 ${RPS_PENALTY_MINUTES} 分钟；胜者 +${RPS_WIN_POINTS} 积分，记录胜负与连胜。`,
      `- 输家在禁言前有 ${LAST_WORDS_SECONDS} 秒可以点击【📝 留下遗言】说一句（最多 ${LAST_WORDS_MAX_LENGTH} 字），遗言会在战报下方单独显示。`,
      '- 猜拳对局不支持观众竞猜。',
      '',
      `🔗 源码仓库：${REPO_URL}`,
    ].join('\n'))
    .setFooter({ text: '猜拳是独立指令：/猜拳 挑战 · /猜拳 加入 · /猜拳 帮助' });
}

async function handleRpsCommand(i) {
  const rawSub = i.options.getSubcommand();
  const sub = RPS_SUBCOMMAND_ALIASES[rawSub] ?? rawSub;

  if (sub === 'help') {
    return i.reply({ embeds: [rpsHelpEmbed()], flags: MessageFlags.Ephemeral });
  }

  if (await checkPenalty(i.user.id)) return i.reply({ content: '⛔ 你仍在惩罚期间，不能参加娱乐游戏。', flags: MessageFlags.Ephemeral });

  if (sub === 'join') {
    const game = games.get(i.channelId);
    if (!game || game.mode !== 'rps') return i.reply({ content: '当前频道没有猜拳对局。', flags: MessageFlags.Ephemeral });
    if (!game.open) return i.reply({ content: '这不是开放猜拳；请等待被挑战者点击【接受挑战】。', flags: MessageFlags.Ephemeral });
    return acceptDuel(i, game);
  }

  if (sub === 'challenge') {
    if (games.has(i.channelId)) return i.reply({ content: '本频道已有进行中的对局，请等它结束。', flags: MessageFlags.Ephemeral });
    const opponent = i.options.getUser('opponent');
    const open = !opponent && (i.options.getBoolean('open') ?? i.options.getBoolean('开放加入') ?? false);
    if (!opponent && !open) return i.reply({ content: '请选择挑战对象，或开启「开放加入」让任何人来当你的对手。', flags: MessageFlags.Ephemeral });
    if (opponent && opponent.id === i.user.id) return i.reply({ content: '不能挑战自己。', flags: MessageFlags.Ephemeral });
    if (opponent && await checkPenalty(opponent.id)) return i.reply({ content: '对方仍在惩罚期间，不能参加游戏。', flags: MessageFlags.Ephemeral });
    return createInviteGame(i, { mode: 'rps', opponent, open });
  }
}

function bombHelpEmbed(config = {}) {
  const muteMinutes = resolveBombMuteMinutes(config);
  return new EmbedBuilder().setTitle('💣 传炸弹 · 玩法说明').setColor(0x3498db)
    .setDescription([
      '**发起与加入**',
      '- `/传炸弹 发起` 在当前频道创建炸弹局，发起者自动加入。',
      '- 其他人点击面板上的【🙋 加入炸弹局】或执行 `/传炸弹 加入` 加入。',
      `- 最少 ${BOMB_MIN_PLAYERS} 人，最多 ${BOMB_MAX_PLAYERS} 人；满 ${BOMB_MAX_PLAYERS} 人立即开始，未满则在 ${BOMB_LOBBY_SECONDS / 60} 分钟后尝试开始（不足 ${BOMB_MIN_PLAYERS} 人则失效）。`,
      '',
      '**传递**',
      '- 开局后炸弹会随机出现在一名参与者手里，只有当前持有者能操作。',
      '- 点击【💣 传炸弹】在下拉菜单里选一名其他参与者传递；不能原路传回上一位持有者。',
      '- 传递不会重置引信。炸弹最多撑 150 秒，面板上的 🟢🟡🔴 是危险等级提示，不会显示准确剩余时间。',
      `- 炸弹爆炸时，持有炸弹的人会被禁言 ${muteMinutes} 分钟。`,
      '',
      '**拆弹**',
      '- 本局第一次拿到炸弹时拆弹尚未解锁；第二次及以后拿到，永久解锁拆弹（成功率 50%）。',
      `- 拆弹失败会当场爆炸，拆弹者被禁言 ${muteMinutes} 分钟。`,
      `- 拆弹成功可在 ${BOMB_TARGET_SECONDS} 秒内指定其他参与者，目标会立刻爆炸并被禁言 ${muteMinutes} 分钟。`,
      `- ${BOMB_TARGET_SECONDS} 秒超时未指定则随机选择目标；没有其他有效目标时由拆弹者承担。`,
      '',
      '**禁言时长**',
      `- 传炸弹所有禁言统一跟随服务器配置：\`/轮盘 配置 禁言分钟:<1-1440>\`（当前 ${muteMinutes} 分钟）。`,
      '',
      '**遗言**',
      `- 被炸的输家在禁言前有 ${LAST_WORDS_SECONDS} 秒可以点击【📝 留下遗言】说一句（最多 ${LAST_WORDS_MAX_LENGTH} 字），会在 BOOOOOOOM 战报下方单独显示。`,
      '',
      '**积分**',
      `- 炸弹爆炸后被禁言的人记为负场（不扣积分）；其余幸存者每人 +${BOMB_WIN_POINTS} 积分，并记胜场与连胜。`,
      '',
      `🔗 源码仓库：${REPO_URL}`,
    ].join('\n'))
    .setFooter({ text: '传炸弹是独立指令：/传炸弹 发起 · /传炸弹 加入 · /传炸弹 帮助' });
}

async function handleBombCommand(i) {
  const rawSub = i.options.getSubcommand();
  const sub = BOMB_SUBCOMMAND_ALIASES[rawSub] ?? rawSub;

  if (sub === 'help') {
    const config = await store.getGuildConfig(i.guildId);
    return i.reply({ embeds: [bombHelpEmbed(config)], flags: MessageFlags.Ephemeral });
  }
  if (await checkPenalty(i.user.id)) return i.reply({ content: '⛔ 你仍在惩罚期间，不能参加娱乐游戏。', flags: MessageFlags.Ephemeral });

  if (sub === 'start') {
    if (games.has(i.channelId)) return i.reply({ content: '本频道已有进行中的对局，请等它结束。', flags: MessageFlags.Ephemeral });
    const game = {
      id: `${i.guildId}:${i.channelId}`,
      guildId: i.guildId, channelId: i.channelId, hostId: i.user.id,
      mode: 'bomb', variant: 'bomb', started: false, accepted: false, pulls: 0,
      players: [i.user.id],
      config: await store.getGuildConfig(i.guildId),
      bomb: { phase: 'lobby', holderId: null, previousHolderId: null, holdCounts: {}, passes: 0, startedAt: null, fuseMs: null, explodeAt: null, targeting: null },
    };
    const expiresAt = Date.now() + BOMB_LOBBY_SECONDS * 1000;
    game.expiresAt = expiresAt;
    const profiles = await store.getProfiles(game.players);
    const response = await i.reply({ embeds: [renderBomb(game, profiles)], components: [bombControls(game)], withResponse: true });
    const message = response.resource.message;
    game.messageId = message.id;
    try { await persistGame(game); } catch (error) { unregisterGame(game); throw error; }
    scheduleBombLobby(game);
    const lobbyFlavor = bombFlavor('lobby', { hostId: game.hostId });
    await postLivePanel(game, {
      content: `${lobbyFlavor}\n点击【🙋 加入炸弹局】或使用 \`/传炸弹 加入\` 参与，满 ${BOMB_MAX_PLAYERS} 人立即开始（<t:${Math.floor(expiresAt / 1000)}:R> 前未满 ${BOMB_MAX_PLAYERS} 人则尝试开始）。`,
    });
    return;
  }

  if (sub === 'join') {
    const game = games.get(i.channelId);
    if (!game || game.mode !== 'bomb') return i.reply({ content: '当前频道没有传炸弹对局。', flags: MessageFlags.Ephemeral });
    return joinBomb(i, game);
  }
}

async function joinBomb(i, game) {
  const b = game.bomb;
  if (b.phase !== 'lobby') return i.reply({ content: '这局已经开始，不能中途加入。', flags: MessageFlags.Ephemeral });
  if (game.players.includes(i.user.id)) return i.reply({ content: '你已经在这场炸弹局里了。', flags: MessageFlags.Ephemeral });
  if (game.players.length >= BOMB_MAX_PLAYERS) return i.reply({ content: '人数已满。', flags: MessageFlags.Ephemeral });
  game.players.push(i.user.id);
  await persistGame(game);
  game.lastInteraction = i;
  const full = game.players.length >= BOMB_MAX_PLAYERS;
  if (i.isButton()) await i.deferUpdate();
  else await i.deferReply({ flags: MessageFlags.Ephemeral });
  if (full) {
    await startBomb(game);
    if (!i.isButton()) await i.editReply('✅ 已加入，满员立即开局！');
    return;
  }
  const joinFlavor = bombFlavor('join', { userId: i.user.id });
  await postLivePanel(game, {
    content: `${joinFlavor}\n当前人数：${game.players.length}/${BOMB_MAX_PLAYERS}`,
    note: `${i.user.username} 加入了炸弹局！`,
  });
  if (!i.isButton()) await i.editReply(`✅ 已加入炸弹局（${game.players.length}/${BOMB_MAX_PLAYERS}）！`);
}

async function finishBombLobby(game) {
  if (games.get(game.channelId) !== game || game.started) return;
  unregisterGame(game);
  await store.deleteGame(game.id);
  const embed = new EmbedBuilder().setTitle('⌛ 传炸弹已结束').setColor(0x7f8c8d)
    .setDescription(`${BOMB_LOBBY_SECONDS / 60} 分钟内人数不足 ${BOMB_MIN_PLAYERS} 人（当前 ${game.players.length} 人），本局自动失效。`)
    .setFooter({ text: '等待超时' });
  await editGameMessage(game, { embeds: [embed], components: [] });
}

async function startBomb(game) {
  if (games.get(game.channelId) !== game || game.started) return;
  clearTimeout(game.expiry);
  game.expiresAt = null;
  game.started = true;
  game.accepted = true;
  const b = game.bomb;
  const holderId = pickInitialHolder(game.players);
  const fuseMs = rollFuseMs();
  const now = Date.now();
  b.phase = 'playing';
  b.holderId = holderId;
  b.previousHolderId = null;
  b.holdCounts = { [holderId]: 1 };
  b.passes = 0;
  b.startedAt = now;
  b.fuseMs = fuseMs;
  b.explodeAt = now + fuseMs;
  b.targeting = null;
  await persistGame(game);
  scheduleBombExplosion(game);
  const level = dangerLevel(fuseMs, fuseMs);
  const startFlavor = bombFlavor('start', { holderId, count: game.players.length });
  await postLivePanel(game, {
    content: `${startFlavor}\n参与者：${game.players.map(p => `<@${p}>`).join('、')}\n危险等级：${level.emoji} ${level.label}\n只有持有者可以点击【💣 传炸弹】或拆弹。`,
    note: '🎮 炸弹局开始！',
  });
}

async function handleButton(i) {
  const [action, ...idParts] = i.customId.split('|');
  const id = idParts.join('|');
  const game = gameById.get(id);
  if (!game) return i.reply({ content: '这局已经结束或不存在。', flags: MessageFlags.Ephemeral });
  if (action.startsWith('lastwords_')) return handleLastWordsButton(i, action, game);
  if (game.pendingLastWords) return i.reply({ content: '本局正在等待遗言结算，请稍候。', flags: MessageFlags.Ephemeral });
  if (action === 'roulette_predict') return showPredictionMenu(i, game);
  if (action === 'roulette_pull') {
    if (!game.started) return i.reply({ content: '本局还没开始。', flags: MessageFlags.Ephemeral });
    if (game.players[game.turn] !== i.user.id) return i.reply({ content: `还没轮到你，当前轮到 <@${game.players[game.turn]}>。`, flags: MessageFlags.Ephemeral });
    game.lastInteraction = i;
    await i.deferUpdate();
    return resolveShot(game, i.user.id, i, false);
  }
  if (await checkPenalty(i.user.id)) return i.reply({ content: '⛔ 你仍在惩罚期间，不能参加其他娱乐游戏。', flags: MessageFlags.Ephemeral });

  if (action.startsWith('bomb_')) {
    return handleBombButton(i, action, game);
  }
  if (action === 'roulette_cancel') {
    if (i.user.id !== game.hostId) return i.reply({ content: '只有发起者可以取消。', flags: MessageFlags.Ephemeral });
    await i.deferUpdate();
    await finishGame(game, { note: '本局邀请/牌桌已由发起者取消。' });
    return;
  }
  if (action === 'roulette_accept') {
    return acceptDuel(i, game);
  }
  if (action.startsWith('roulette_rps_')) {
    return handleRpsPick(i, game, action.slice('roulette_rps_'.length));
  }
  if (action === 'roulette_start') {
    if (game.mode !== 'group') return i.reply({ content: '只有多人牌桌可以手动开始。', flags: MessageFlags.Ephemeral });
    if (i.user.id !== game.hostId) return i.reply({ content: '只有发起者可以开始。', flags: MessageFlags.Ephemeral });
    if (game.players.length < 3) return i.reply({ content: '多人模式至少需要 3 名玩家。', flags: MessageFlags.Ephemeral });
    if (game.started) return i.reply({ content: '这局已经开始。', flags: MessageFlags.Ephemeral });
    clearExpiry(game); game.started = true;
    await persistGame(game);
    scheduleTurn(game);
    game.lastInteraction = i;
    await i.deferUpdate();
    await announceTurn(game, `🎮 多人轮盘开始！玩家：${game.players.map(p => `<@${p}>`).join('、')}`);
    return;
  }
  if (action === 'roulette_join') return join(i, game);
}

async function acceptDuel(i, game) {
  if (game.mode !== 'duel' && game.mode !== 'rps') return i.reply({ content: '只有单挑/猜拳邀请可以接受。', flags: MessageFlags.Ephemeral });
  if (game.open) {
    if (i.user.id === game.hostId) return i.reply({ content: '不能接受自己的挑战，等其他人来应战吧。', flags: MessageFlags.Ephemeral });
  } else if (i.user.id !== game.opponentId) {
    return i.reply({ content: '只有被挑战者可以接受。', flags: MessageFlags.Ephemeral });
  }
  if (game.started) return i.reply({ content: '这局已经开始。', flags: MessageFlags.Ephemeral });
  if (game.open) {
    game.opponentId = i.user.id;
    if (!game.players.includes(i.user.id)) game.players.push(i.user.id);
  }
  game.accepted = true; clearExpiry(game); game.started = true;
  if (game.mode === 'rps') {
    game.rps = { round: 0, scores: { [game.players[0]]: 0, [game.players[1]]: 0 }, picks: {} };
  }
  await persistGame(game);
  if (game.mode === 'rps') scheduleRpsRound(game);
  else scheduleTurn(game);
  game.lastInteraction = i;
  if (i.isButton()) await i.deferUpdate();
  else await i.deferReply({ flags: MessageFlags.Ephemeral });
  if (game.mode === 'rps') {
    // 在频道最新消息里发一份带出拳按钮的面板，并把这条消息设为后续刷新的“活面板”。
    await postLivePanel(game, {
      content: `✊ 猜拳开始！<@${game.hostId}> 与 <@${game.opponentId}> 对决：三局两胜，最多 ${RPS_MAX_ROUNDS} 轮。\n${rpsWaitingLine(game)}`,
      note: '对方已接受挑战，猜拳开始！',
    });
    if (!i.isButton()) await i.editReply('✅ 你已应战，猜拳开始！');
    return;
  }
  await announceTurn(game, `🎮 单挑开始！<@${game.hostId}> 与 <@${game.opponentId}> 的对决正式开局。`);
  if (!i.isButton()) await i.editReply('✅ 你已应战，单挑开始！');
}

async function handleRpsPick(i, game, gesture) {
  // 先确认交互，避免数据库/面板/频道请求耗时超过 3 秒时 Discord 显示「处理指令时出错」。
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = content => i.editReply({ content });
  if (game.mode !== 'rps') return reply('这不是猜拳对局。');
  if (!game.started) return reply('猜拳还没开始。');
  if (!game.players.includes(i.user.id)) return reply('你不是这局的玩家。');
  if (!RPS_GESTURES[gesture]) return reply('无效的出拳。');
  if (await checkPenalty(i.user.id)) return reply('⛔ 你仍在惩罚期间，不能参加娱乐游戏。');
  if (resolvingRps.has(game.id)) return reply('本轮正在结算，请稍候。');
  if (game.rps.picks[i.user.id]) {
    const mine = RPS_GESTURES[game.rps.picks[i.user.id]];
    return reply(`你本轮已经出拳了（${mine.emoji} ${mine.label}），等待对方出拳。`);
  }
  const round = game.rps.round;
  game.rps.picks[i.user.id] = gesture;
  await persistGame(game);
  const waiting = rpsWaiting(game);
  if (waiting.length) {
    await reply(`✅ 你已出拳（${RPS_GESTURES[gesture].emoji} ${RPS_GESTURES[gesture].label}），等待对方。`);
    // 在最新消息里重发带出拳按钮的面板，方便直接按。
    await postLivePanel(game, {
      content: `✊ <@${i.user.id}> 已出拳，等待 ${waiting.map(id => `<@${id}>`).join('、')} 出拳。`,
      note: '等待对方出拳。',
    });
    return;
  }
  await reply(`✅ 你已出拳（${RPS_GESTURES[gesture].emoji} ${RPS_GESTURES[gesture].label}），双方都已出拳，正在结算……`);
  return resolveRpsRound(game, { round });
}

async function resolveRpsRound(game, { automatic = false, round = game.rps.round } = {}) {
  if (games.get(game.channelId) !== game || !game.started || game.mode !== 'rps') return;
  if (game.rps.round !== round || resolvingRps.has(game.id)) return;
  resolvingRps.add(game.id);
  try {
    clearTurnTimer(game);
    const [a, b] = game.players;
    const picks = { ...game.rps.picks };
    const verdict = judgeRpsRound(a, b, picks);
    const { winnerId, loserId, missing } = verdict;
    const gestureOf = id => RPS_GESTURES[picks[id]];
    let resultText;
    if (missing.length === 2) {
      resultText = '双方都没有出拳';
    } else if (missing.length === 1) {
      resultText = `<@${winnerId}> 已出拳，<@${loserId}> 超时未出拳，本轮 <@${winnerId}> 获胜！`;
    } else if (verdict.tie) {
      resultText = '双方出了相同的拳，平局！';
    } else {
      resultText = `<@${winnerId}> 获胜！`;
    }
    if (winnerId) game.rps.scores[winnerId] = (game.rps.scores[winnerId] ?? 0) + 1;
    game.rps.round += 1;
    const roundNo = game.rps.round;
    const [sa, sb] = [game.rps.scores[a] ?? 0, game.rps.scores[b] ?? 0];
    const roundLines = [
      `✊ 第${RPS_ROUND_NAMES[roundNo] ?? roundNo}轮结果`,
      `<@${a}>：${picks[a] ? `${gestureOf(a).emoji} ${gestureOf(a).label}` : '⏳ 未出拳'}`,
      `<@${b}>：${picks[b] ? `${gestureOf(b).emoji} ${gestureOf(b).label}` : '⏳ 未出拳'}`,
      '',
      resultText,
      '',
      '当前比分',
      `<@${a}> ${sa} : ${sb} <@${b}>`,
    ];
    const theme = themeOf(await store.getProfile(game.hostId));
    const roundEmbed = new EmbedBuilder().setTitle(`✊ 第${RPS_ROUND_NAMES[roundNo] ?? roundNo}轮结果`).setColor(theme.color).setDescription(roundLines.slice(1).join('\n'));
    await getChannel(game).then(ch => ch.send({ embeds: [roundEmbed], allowedMentions: { parse: ['users'] } })).catch(error => console.error('[rps] 发送本轮结果失败:', error.message));
    const finished = isRpsFinished(game.rps.scores, roundNo);
    if (finished) {
      if (sa === sb) {
        await finishRps(game, { winnerId: null, loserId: null, scores: { a, b, sa, sb } });
        return;
      }
      const win = sa > sb ? a : b;
      await finishRps(game, { winnerId: win, loserId: win === a ? b : a, scores: { a, b, sa, sb } });
      return;
    }
    game.rps.picks = {};
    await persistGame(game);
    scheduleRpsRound(game);
    // 下一轮开始：在最新消息里重发带出拳按钮的面板。
    await postLivePanel(game, {
      content: `✊ 第${RPS_ROUND_NAMES[roundNo] ?? roundNo}轮结果：${resultText}\n当前比分：${rpsScoreLine(game)}\n${rpsWaitingLine(game)}`,
      note: `第${RPS_ROUND_NAMES[roundNo] ?? roundNo}轮：${resultText}`,
    });
  } finally {
    resolvingRps.delete(game.id);
  }
}

async function finishRps(game, { winnerId, loserId, scores }) {
  if (games.get(game.channelId) !== game && gameById.get(game.id) !== game) return;
  if (winnerId == null) return finalizeRps(game, { winnerId, loserId, scores });
  if (game.pendingLastWords || finalizingLastWords.has(game.id)) return;
  await beginLastWords(game, { mode: 'rps', loserId, payload: { winnerId, loserId, scores } });
}

async function finalizeRps(game, { winnerId, loserId, scores, lastWords = null }) {
  if (games.get(game.channelId) !== game && gameById.get(game.id) !== game) return;
  unregisterGame(game);
  const { a, b, sa, sb } = scores;
  const theme = themeOf(await store.getProfile(game.hostId));
  const draw = !winnerId;
  let timeoutText = '';
  let delta = new Map();
  let penaltyUntil = null;
  if (!draw) {
    const correctPredictors = await store.getCorrectPredictors(game.id, loserId);
    delta = await store.recordResult({
      winnerIds: [winnerId], loserIds: [loserId], correctPredictors,
      winnerPoints: RPS_WIN_POINTS, predictionPoints: PREDICTION_POINTS,
    });
    penaltyUntil = Date.now() + RPS_PENALTY_MINUTES * 60000;
    await store.setPenalty(loserId, penaltyUntil);
    timeoutText = `\n${await timeoutMember(game.guildId, loserId, RPS_PENALTY_MINUTES, '猜拳死斗失败')}`;
  }
  const profiles = await store.getProfiles(game.players);
  const reportLines = draw
    ? [
        `最终比分：<@${a}> ${sa} : ${sb} <@${b}>`,
        `${RPS_MAX_ROUNDS} 轮后仍为平局，本局作废，不结算积分也不执行禁言。`,
      ]
    : [
        `胜者：<@${winnerId}>`,
        `败者：<@${loserId}>`,
        '',
        `最终比分：<@${a}> ${sa} : ${sb} <@${b}>`,
        '',
        `🏅 <@${winnerId}> +${delta.get(winnerId) ?? RPS_WIN_POINTS} 积分（累计 ${profiles.get(winnerId)?.points ?? 0} 分）`,
        `<@${loserId}> 将接受禁言 ${RPS_PENALTY_MINUTES} 分钟。`,
      ];
  const report = reportLines.join('\n');
  const historyReport = draw ? report : `${report}\n\n${lastWordsLine(loserId, lastWords)}`;
  const historyEntry = {
    gameId: game.id, guildId: game.guildId, channelId: game.channelId,
    mode: 'rps', variant: 'rps', players: game.players,
    winnerId: winnerId ?? null, loserId: loserId ?? null, pulls: game.rps.round, report: historyReport,
  };
  await store.saveHistory(historyEntry);
  await store.deleteGame(game.id);
  await store.clearPredictions(game.id);
  const embed = new EmbedBuilder()
    .setTitle(draw ? '🤝 猜拳死斗 · 平局结束' : '🏆 死斗结束')
    .setColor(theme.endColor)
    .setDescription(report + (timeoutText ? `\n${timeoutText.trim()}` : ''));
  await editGameMessage(game, { embeds: [embed], components: [] });
  await getChannel(game).then(ch => ch.send({ embeds: [embed], allowedMentions: { parse: ['users'] } })).catch(() => {});
  if (!draw) await sendLastWordsPanel(game, loserId, lastWords);
  console.log(`[rps] 对局结束 ${game.id} 比分 ${sa}:${sb} winner=${winnerId ?? 'draw'}`);
}

async function memberLabels(game, ids) {
  const guild = client.guilds.cache.get(game.guildId) ?? await client.guilds.fetch(game.guildId);
  const members = await Promise.all(ids.map(async id => {
    try { return await guild.members.fetch(id); } catch { return null; }
  }));
  const labels = new Map();
  ids.forEach((id, index) => {
    const name = members[index]?.displayName ?? members[index]?.user?.username ?? `玩家 ${index + 1}`;
    labels.set(id, String(name).slice(0, 100));
  });
  return labels;
}

async function handleBombButton(i, action, game) {
  if (game.mode !== 'bomb') return i.reply({ content: '这不是传炸弹对局。', flags: MessageFlags.Ephemeral });
  const b = game.bomb;
  if (action === 'bomb_join') return joinBomb(i, game);
  if (action === 'bomb_cancel') {
    if (i.user.id !== game.hostId) return i.reply({ content: '只有发起者可以取消。', flags: MessageFlags.Ephemeral });
    if (b.phase !== 'lobby') return i.reply({ content: '炸弹局已经开始，不能取消。', flags: MessageFlags.Ephemeral });
    await i.deferUpdate();
    await finishBombLobby(game);
    return;
  }
  if (b.phase === 'lobby') return i.reply({ content: '炸弹局还没开始，请先加入。', flags: MessageFlags.Ephemeral });
  if (action === 'bomb_pass') {
    if (b.phase !== 'playing') return i.reply({ content: '现在不是传递阶段。', flags: MessageFlags.Ephemeral });
    if (i.user.id !== b.holderId) return i.reply({ content: `现在不是你持有炸弹，当前持有者：<@${b.holderId}>。`, flags: MessageFlags.Ephemeral });
    const targets = eligiblePassTargets(game.players, b.holderId, b.previousHolderId);
    if (!targets.length) return i.reply({ content: '没有可以传递的目标（不能传给自己或上一位持有者）。', flags: MessageFlags.Ephemeral });
    const labels = await memberLabels(game, targets);
    const row = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`bomb_pass_select|${game.id}`)
      .setPlaceholder('选择要把炸弹传给谁')
      .addOptions(targets.map(id => ({ label: labels.get(id), value: id, description: '把炸弹传给他' }))));
    return i.reply({ content: '💣 选择下一位持有者（不能传回上一位持有者）。', components: [row], flags: MessageFlags.Ephemeral });
  }
  if (action === 'bomb_defuse') {
    if (b.phase !== 'playing') return i.reply({ content: '现在不是拆弹阶段。', flags: MessageFlags.Ephemeral });
    if (i.user.id !== b.holderId) return i.reply({ content: `只有当前持有者可以拆弹，当前持有者：<@${b.holderId}>。`, flags: MessageFlags.Ephemeral });
    if (!canDefuse(b.holdCounts, b.holderId)) return i.reply({ content: '你本局第一次拿到炸弹，拆弹尚未解锁；第二次及以后拿到才会解锁（成功率 50%）。', flags: MessageFlags.Ephemeral });
    if (resolvingBombs.has(game.id)) return i.reply({ content: '正在处理，请稍候。', flags: MessageFlags.Ephemeral });
    resolvingBombs.add(game.id);
    try {
      await i.deferUpdate();
      if (resolveDefuse()) {
        b.phase = 'targeting';
        b.targeting = { defuserId: b.holderId, deadline: Date.now() + BOMB_TARGET_SECONDS * 1000 };
        clearTurnTimer(game);
        await persistGame(game);
        scheduleBombTargeting(game);
        const successFlavor = bombFlavor('defuseAnnounce', { defuserId: b.targeting.defuserId });
        await postLivePanel(game, {
          content: `${successFlavor}\n请在 ${BOMB_TARGET_SECONDS} 秒内指定一名其他参与者作为爆炸目标（超时则随机选择）。`,
          note: '🛠️ 拆弹成功！请在限定时间内指定爆炸目标。',
        });
        // 额外把「选择爆炸目标」的下拉菜单直接发给拆弹者，不用再去翻面板找按钮。
        const targets = game.players.filter(id => id !== b.targeting.defuserId);
        if (targets.length) {
          const labels = await memberLabels(game, targets);
          const row = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
            .setCustomId(`bomb_target_select|${game.id}`)
            .setPlaceholder('选择要炸的人')
            .addOptions(targets.map(id => ({ label: labels.get(id), value: id, description: '立刻爆炸并被禁言' }))));
          await i.followUp({ content: `${successFlavor}\n请在 ${BOMB_TARGET_SECONDS} 秒内选择爆炸目标（超时随机选择）。`, components: [row], flags: MessageFlags.Ephemeral })
            .catch(error => console.error('[bomb] 发送目标选择菜单失败:', error.message));
        } else {
          await finishBomb(game, { kind: 'defuse_success', defuserId: b.targeting.defuserId, targetId: b.targeting.defuserId, mutedId: b.targeting.defuserId });
        }
      } else {
        await finishBomb(game, { kind: 'defuse_fail', defuserId: b.holderId, mutedId: b.holderId });
      }
    } finally {
      resolvingBombs.delete(game.id);
    }
    return;
  }
  if (action === 'bomb_pick_target') {
    if (b.phase !== 'targeting') return i.reply({ content: '现在不是指定目标的阶段。', flags: MessageFlags.Ephemeral });
    if (i.user.id !== b.targeting.defuserId) return i.reply({ content: `只有拆弹者 <@${b.targeting.defuserId}> 可以指定目标。`, flags: MessageFlags.Ephemeral });
    const targets = game.players.filter(id => id !== b.targeting.defuserId);
    if (!targets.length) return i.reply({ content: '没有其他参与者，爆炸将由拆弹者承担。', flags: MessageFlags.Ephemeral });
    const labels = await memberLabels(game, targets);
    const row = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`bomb_target_select|${game.id}`)
      .setPlaceholder('选择要炸的人')
      .addOptions(targets.map(id => ({ label: labels.get(id), value: id, description: '立刻爆炸并被禁言' }))));
    return i.reply({ content: `🎯 选择爆炸目标（${BOMB_TARGET_SECONDS} 秒内选择，超时随机）。`, components: [row], flags: MessageFlags.Ephemeral });
  }
}

async function handleBombSelect(i) {
  const kind = i.customId.split('|')[0];
  const game = gameById.get(i.customId.slice(i.customId.indexOf('|') + 1));
  if (!game) return i.reply({ content: '这局已经结束或不存在。', flags: MessageFlags.Ephemeral });
  if (game.mode !== 'bomb') return i.reply({ content: '这不是传炸弹对局。', flags: MessageFlags.Ephemeral });
  if (game.pendingLastWords) return i.reply({ content: '本局正在等待遗言结算，请稍候。', flags: MessageFlags.Ephemeral });
  if (await checkPenalty(i.user.id)) return i.reply({ content: '⛔ 你仍在惩罚期间，不能参加其他娱乐游戏。', flags: MessageFlags.Ephemeral });
  const b = game.bomb;
  const targetId = i.values[0];
  if (kind === 'bomb_pass_select') {
    if (b.phase !== 'playing') return i.reply({ content: '现在不是传递阶段。', flags: MessageFlags.Ephemeral });
    if (i.user.id !== b.holderId) return i.reply({ content: '只有当前持有者可以传递炸弹。', flags: MessageFlags.Ephemeral });
    const targets = eligiblePassTargets(game.players, b.holderId, b.previousHolderId);
    if (!targets.includes(targetId)) return i.reply({ content: '不能把炸弹传给自己或上一位持有者。', flags: MessageFlags.Ephemeral });
    const from = b.holderId;
    b.previousHolderId = from;
    b.holderId = targetId;
    b.holdCounts[targetId] = (b.holdCounts[targetId] ?? 0) + 1;
    b.passes += 1;
    await persistGame(game);
    await i.deferUpdate();
    const defuseUnlocked = canDefuse(b.holdCounts, targetId);
    const level = dangerLevel(bombRemainingMs(game), b.fuseMs);
    const passFlavor = bombFlavor('pass', { from, to: targetId });
    const text = `${passFlavor}\n\n当前持有者：<@${targetId}>\n已传递：${b.passes} 次\n危险等级：${level.emoji} ${level.label}${defuseUnlocked ? '\n🛠️ 拆弹已解锁（成功率 50%）' : '\n🔒 第一次拿到炸弹，拆弹尚未解锁'}`;
    await postLivePanel(game, { content: text });
    return;
  }
  if (kind === 'bomb_target_select') {
    if (b.phase !== 'targeting') return i.reply({ content: '现在不是指定目标的阶段。', flags: MessageFlags.Ephemeral });
    if (i.user.id !== b.targeting.defuserId) return i.reply({ content: '只有拆弹者可以指定目标。', flags: MessageFlags.Ephemeral });
    if (targetId === b.targeting.defuserId || !game.players.includes(targetId)) return i.reply({ content: '无效的目标，不能选择自己。', flags: MessageFlags.Ephemeral });
    await i.deferUpdate();
    await finishBomb(game, { kind: 'defuse_success', defuserId: b.targeting.defuserId, targetId, mutedId: targetId });
    return;
  }
}

async function finishBomb(game, { kind, defuserId = null, targetId = null, mutedId }) {
  if (games.get(game.channelId) !== game && gameById.get(game.id) !== game) return;
  if (finishingBombs.has(game.id) || game.pendingLastWords || finalizingLastWords.has(game.id)) return;
  finishingBombs.add(game.id);
  try {
    const b = game.bomb;
    const durationSeconds = b.startedAt ? (Date.now() - b.startedAt) / 1000 : 0;
    await beginLastWords(game, { mode: 'bomb', loserId: mutedId, payload: { kind, defuserId, targetId, mutedId, durationSeconds } });
  } finally {
    finishingBombs.delete(game.id);
  }
}

async function finalizeBomb(game, { kind, defuserId = null, targetId = null, mutedId, durationSeconds = null, lastWords = null }) {
  if (games.get(game.channelId) !== game && gameById.get(game.id) !== game) return;
  unregisterGame(game);
  const b = game.bomb;
  const mutedMinutes = resolveBombMuteMinutes(game.config);
  const finalHolderId = kind === 'defuse_success' ? targetId : b.holderId;
  const actualDurationSeconds = durationSeconds ?? (b.startedAt ? (Date.now() - b.startedAt) / 1000 : 0);
  const winnerIds = game.players.filter(id => id !== mutedId);
  const delta = await store.recordResult({
    winnerIds, loserIds: [mutedId], correctPredictors: [],
    winnerPoints: BOMB_WIN_POINTS, predictionPoints: 0,
  });
  const profiles = await store.getProfiles(game.players);
  const pointsText = winnerIds.length
    ? `🏅 本局幸存者奖励：${winnerIds.map(id => `<@${id}> +${delta.get(id) ?? BOMB_WIN_POINTS} 分`).join('、')}\n📈 当前积分：${game.players.map(id => `<@${id}> ${profiles.get(id)?.points ?? 0}`).join('｜')}`
    : '本局没有幸存者，不结算积分。';
  const timeoutText = await timeoutMember(game.guildId, mutedId, mutedMinutes, kind === 'defuse_fail' ? '传炸弹拆弹失败' : '传炸弹爆炸');
  const penaltyUntil = Date.now() + mutedMinutes * 60000;
  await store.setPenalty(mutedId, penaltyUntil);
  const report = buildBombReport({
    kind, holderId: b.holderId, defuserId, targetId, passes: b.passes, durationSeconds: actualDurationSeconds, finalHolderId, mutedMinutes, pointsText,
  });
  const historyEntry = {
    gameId: game.id, guildId: game.guildId, channelId: game.channelId,
    mode: 'bomb', variant: 'bomb', players: game.players,
    winnerId: null, loserId: mutedId, pulls: b.passes, report: `${report}\n\n${lastWordsLine(mutedId, lastWords)}`,
  };
  await store.saveHistory(historyEntry);
  await store.deleteGame(game.id);
  await store.clearPredictions(game.id);
  const theme = themeOf(await store.getProfile(game.hostId));
  const embed = new EmbedBuilder().setTitle('💥 BOOOOOOOM！！').setColor(theme.endColor)
    .setDescription(report + `\n\n${timeoutText}`);
  await editGameMessage(game, { embeds: [embed], components: [] });
  await getChannel(game).then(ch => ch.send({ embeds: [embed], allowedMentions: { parse: ['users'] } })).catch(() => {});
  await sendLastWordsPanel(game, mutedId, lastWords);
  console.log(`[bomb] 对局结束 ${game.id} kind=${kind} muted=${mutedId} passes=${b.passes}`);
}

async function showPredictionMenu(i, game) {
  if (!game.players.length) return i.reply({ content: '当前没有可竞猜的玩家。', flags: MessageFlags.Ephemeral });
  const predictions = await store.getPredictions(game.id);
  const existing = predictions.find(p => p.user_id === i.user.id);
  const takenByOther = new Set(predictions.filter(p => p.user_id !== i.user.id).map(p => p.target_id));
  const guild = client.guilds.cache.get(game.guildId) ?? await client.guilds.fetch(game.guildId);
  const members = await Promise.all(game.players.map(async id => {
    try { return await guild.members.fetch(id); } catch { return null; }
  }));
  const eligiblePlayers = game.players.filter(id => id !== i.user.id);
  if (!eligiblePlayers.length) return i.reply({ content: '你是本局玩家，不能竞猜自己；当前没有其他可竞猜玩家。', flags: MessageFlags.Ephemeral });
  const options = eligiblePlayers.map((id, index) => {
    const memberName = members[index]?.displayName ?? members[index]?.user?.username ?? `玩家 ${index + 1}`;
    return {
      label: memberName.slice(0, 100),
      description: existing?.target_id === id ? '你已押注此玩家' : takenByOther.has(id) ? '已被其他观众押注' : '猜这位玩家会中弹',
      value: id,
      default: existing?.target_id === id,
    };
  });
  const row = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(`roulette_predict_select|${game.id}`)
    .setPlaceholder(existing ? '你已押注；可改选其他未被押注的玩家' : '选择你认为会中弹的玩家')
    .addOptions(options));
  return i.reply({ content: `🔮 观众竞猜：猜中 +${PREDICTION_POINTS} 积分（每位玩家只能被押注一次，玩家本人也可押注他人）。`, components: [row], flags: MessageFlags.Ephemeral });
}

async function handleSelect(i) {
  if (i.customId.startsWith('bomb_pass_select|') || i.customId.startsWith('bomb_target_select|')) {
    return handleBombSelect(i);
  }
  if (!i.customId.startsWith('roulette_predict_select|')) return;
  const game = gameById.get(i.customId.slice('roulette_predict_select|'.length));
  if (!game) return i.reply({ content: '这局已经结束或不存在。', flags: MessageFlags.Ephemeral });
  if (game.pendingLastWords) return i.reply({ content: '本局正在等待遗言结算，请稍候。', flags: MessageFlags.Ephemeral });
  const targetId = i.values[0];
  if (!game.players.includes(targetId)) return i.reply({ content: '无效的目标玩家。', flags: MessageFlags.Ephemeral });
  if (targetId === i.user.id) return i.reply({ content: '观众不能竞猜自己，请选择其他玩家。', flags: MessageFlags.Ephemeral });
  const existing = (await store.getPredictions(game.id)).find(p => p.user_id === i.user.id);
  if (existing?.target_id === targetId) return i.reply({ content: '你已经押注了这位玩家。', flags: MessageFlags.Ephemeral });
  if (existing) await store.clearUserPrediction(game.id, i.user.id);
  const result = await store.addPrediction(game.id, game.guildId, i.user.id, targetId);
  if (result === 'taken') return i.reply({ content: '这位玩家已经被其他观众押注了，请换一位。', flags: MessageFlags.Ephemeral });
  if (result === 'already') return i.reply({ content: '你已经参与过竞猜了。', flags: MessageFlags.Ephemeral });
  game.lastInteraction = i;
  await refresh(game, `🔮 <@${i.user.id}> 押注 <@${targetId}> 会中弹！`);
  return i.reply({ content: `✅ 已押注 <@${targetId}>，猜中可获得 ${PREDICTION_POINTS} 积分！`, flags: MessageFlags.Ephemeral });
}

async function join(i, game) {
  if (!game) return i.reply({ content: '当前没有轮盘桌。', flags: MessageFlags.Ephemeral });
  if (game.pendingLastWords) return i.reply({ content: '本局正在等待遗言结算，请稍候。', flags: MessageFlags.Ephemeral });
  if (game.mode === 'bomb') return i.reply({ content: '这是传炸弹对局，请使用 `/传炸弹 加入` 或点击炸弹面板上的按钮。', flags: MessageFlags.Ephemeral });
  if (game.mode === 'rps') return i.reply({ content: '这是猜拳对局，请使用 `/猜拳 加入` 或点击牌桌上的按钮。', flags: MessageFlags.Ephemeral });
  if (game.mode === 'duel' && game.open) {
    if (i.user.id === game.hostId) return i.reply({ content: '不能接受自己的挑战，等其他人来应战吧。', flags: MessageFlags.Ephemeral });
    return acceptDuel(i, game);
  }
  if (game.mode !== 'group') return i.reply({ content: '这是单挑邀请，不能加入；请等待被挑战者接受。', flags: MessageFlags.Ephemeral });
  if (game.started) return i.reply({ content: '本局已经开始，不能中途加入。', flags: MessageFlags.Ephemeral });
  if (game.players.includes(i.user.id)) return i.reply({ content: '你已经在桌上了。', flags: MessageFlags.Ephemeral });
  if (game.players.length >= game.config.maxPlayers) return i.reply({ content: '玩家人数已满。', flags: MessageFlags.Ephemeral });
  game.players.push(i.user.id);
  await persistGame(game);
  game.lastInteraction = i;
  if (i.isButton()) await i.deferUpdate();
  await refresh(game, `${i.user.username} 加入了牌桌！`);
  if (i.isButton()) {
    const need = Math.max(0, 3 - game.players.length);
    await announce(game, need > 0
      ? `👋 <@${i.user.id}> 加入了牌桌（${game.players.length} 人），还差 ${need} 人才能开始。`
      : `👋 <@${i.user.id}> 加入了牌桌（${game.players.length} 人）。已满 3 人，<@${game.hostId}> 请点击【开始游戏】！`);
    return;
  }
  return i.reply({ content: `✅ 已加入牌桌（${game.players.length} 人）！`, flags: MessageFlags.Ephemeral });
}

async function resolveShot(game, playerId, interaction = null, automatic = false) {
  if (games.get(game.channelId) !== game || !game.started || game.players[game.turn] !== playerId) return;
  if (game.pendingLastWords || finalizingLastWords.has(game.id)) return;
  clearTurnTimer(game);
  const total = capacity(game);
  const remainingBullets = Math.max(1, shots(game) - game.pulls);
  const remainingChambers = Math.max(1, total - game.pulls);
  game.pulls++;
  const t = themeOf(await store.getProfile(game.hostId));
  let boom = Math.random() < remainingBullets / remainingChambers;
  let effect = null;
  let effectText = '';

  if (!boom && game.variant === 'mystery') {
    effect = MYSTERY_EFFECTS[Math.floor(Math.random() * MYSTERY_EFFECTS.length)];
    if (effect === 'safe') {
      effectText = `${t.mystery} 空盒：${t.safe}`;
    } else if (effect === 'kick') {
      boom = true;
      effectText = `${t.mystery} ${t.kick}`;
    } else if (effect === 'reverse') {
      const nextDirection = game.direction * -1;
      effectText = `${t.mystery} ${t.reverse} 下一回合方向将变为${nextDirection === -1 ? '逆向' : '正向'}。`;
    } else if (effect === 'double') {
      const next = (game.turn + 1) % game.players.length;
      game.turn = (next + 1) % game.players.length;
      effectText = `${t.mystery} 双倍快进：跳过 <@${game.players[next]}>，轮到 <@${game.players[game.turn]}>。`;
    }
    game.lastEffect = effect;
  }

  if (!boom) {
    if (game.variant === 'reverse') game.direction *= -1;
    else if (effect === 'reverse') game.direction *= -1;
    const n = game.players.length;
    game.turn = (game.turn + game.direction + n) % n;
    await persistGame(game);
    scheduleTurn(game);
    const prefix = `${automatic ? '⏱️ 超时自动扣动扳机：' : ''}${effectText ? `${effectText}\n` : ''}${t.safe}`;
    await announceTurn(game, `${prefix}\n💨 <@${playerId}> 扣动扳机，空膛！还剩 ${Math.max(0, total - game.pulls)} 格（其中爆响 ${Math.max(1, shots(game) - game.pulls)} 格）。`);
    return;
  }

  // 爆响：先进入遗言阶段，提交/跳过后再结算并生成赛后战报
  await beginLastWords(game, { mode: 'roulette', loserId: playerId, payload: { playerId, automatic, effectText } });
}

async function finalizeRouletteLoss(game, { playerId, automatic = false, effectText = '', lastWords = null }) {
  const minutes = game.config.timeoutMinutes;
  const t = themeOf(await store.getProfile(game.hostId));
  const winnerIds = game.players.filter(id => id !== playerId);
  const loserIds = [playerId];
  const correctPredictors = await store.getCorrectPredictors(game.id, playerId);
  const winnerPoints = (game.variant === 'crazy' ? 20 : 10) + Math.max(0, game.pulls - 1) * 2;
  const delta = await store.recordResult({
    winnerIds, loserIds, correctPredictors, winnerPoints, predictionPoints: PREDICTION_POINTS,
  });

  const penaltyUntil = Date.now() + minutes * 60000;
  await store.setPenalty(playerId, penaltyUntil);
  const timeoutText = `\n${await timeoutMember(game.guildId, playerId, minutes, automatic ? '轮盘回合超时后自动开枪命中' : '俄罗斯轮盘娱乐局失败')}`;

  const profiles = await store.getProfiles([...game.players, ...correctPredictors]);
  const reportLines = [
    `${automatic ? '⏱️ 超时自动扣动扳机！\n' : ''}${effectText ? `${effectText}\n` : ''}${t.boom} <@${playerId}> 中弹出局！`,
    `模式：${MODE_LABELS[game.mode]} · ${VARIANTS[game.variant].emoji} ${VARIANTS[game.variant].label}`,
    `玩家：${game.players.map(p => `<@${p}>`).join('、')}`,
    `开枪次数：${game.pulls}｜弹容量：${capacity(game)}｜爆响数：${shots(game)}`,
    `胜者：${winnerIds.map(id => `<@${id}>（+${delta.get(id) ?? 0} 分）`).join('、')}`,
    `败者：<@${playerId}>（积分不扣减，惩罚至 <t:${Math.floor(penaltyUntil / 1000)}:R>）`,
  ];
  if (correctPredictors.length) {
    reportLines.push(`🔮 竞猜命中：${correctPredictors.map(id => `<@${id}>（+${delta.get(id) ?? PREDICTION_POINTS} 分）`).join('、')}`);
  } else reportLines.push('🔮 本局无人猜中爆响者。');
  if (profiles.size) {
    reportLines.push('📈 当前积分：' + [...new Set([...game.players, ...correctPredictors])].map(id => `<@${id}> ${profiles.get(id).points}`).join('｜'));
  }
  reportLines.push('受罚期间不能参加其他娱乐游戏。', timeoutText.trim());
  const report = reportLines.filter(Boolean).join('\n');

  const historyEntry = {
    gameId: game.id, guildId: game.guildId, channelId: game.channelId,
    mode: game.mode, variant: game.variant, players: game.players,
    winnerId: winnerIds[0] ?? null, loserId: playerId, pulls: game.pulls,
    report: `${report}\n\n${lastWordsLine(playerId, lastWords)}`,
  };
  await store.saveHistory(historyEntry);
  await store.deleteGame(game.id);
  await store.clearPredictions(game.id);
  unregisterGame(game);

  const embed = new EmbedBuilder().setTitle('📜 赛后战报 · 本局结束').setColor(t.endColor).setDescription(report);
  await editGameMessage(game, { embeds: [embed], components: [] });
  await getChannel(game).then(ch => ch.send({ embeds: [embed] })).catch(() => {});
  await sendLastWordsPanel(game, playerId, lastWords);
}

await store.init();
await register();
await client.login(token);
