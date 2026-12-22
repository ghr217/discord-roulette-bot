import { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, PermissionFlagsBits } from 'discord.js';

const token = process.env.DISCORD_TOKEN;
const clientId = process.env.DISCORD_CLIENT_ID;
const guildId = process.env.DISCORD_GUILD_ID;
if (!token || !clientId) throw new Error('DISCORD_TOKEN and DISCORD_CLIENT_ID are required');

const configs = new Map();
const games = new Map();
const penalties = new Map();
const defaultConfig = { timeoutMinutes: 5, maxPlayers: 8, joinSeconds: 300 };
const turnTimers = new Map();
function clearTurnTimer(game) {
  const timer = turnTimers.get(game.id);
  if (timer) clearTimeout(timer);
  turnTimers.delete(game.id);
  game.turnGeneration = (game.turnGeneration ?? 0) + 1;
  game.turnDeadline = null;
}
const scheduleTurn = game => {
  clearTurnTimer(game);
  const generation = game.turnGeneration;
  game.turnDeadline = Date.now() + 60000;
  const timer = setTimeout(() => {
    if (games.get(game.channelId) !== game || !game.started || game.turnGeneration !== generation) return;
    const playerId = game.players[game.turn];
    resolveShot(game, playerId, null, true).catch(error => console.error('Automatic turn failed:', error));
  }, 60000);
  turnTimers.set(game.id, timer);
};

const commands = [
  new SlashCommandBuilder().setName('roulette').setNameLocalizations({ 'zh-CN': '轮盘' }).setDescription('俄罗斯轮盘').setDescriptionLocalizations({ 'zh-CN': '俄罗斯轮盘游戏' })
    .addSubcommand(s => s.setName('duel').setNameLocalizations({ 'zh-CN': '单挑' }).setDescription('发起单挑轮盘').setDescriptionLocalizations({ 'zh-CN': '邀请一名玩家进行单挑' }).addUserOption(o => o.setName('opponent').setNameLocalizations({ 'zh-CN': '对手' }).setDescription('挑战对象').setDescriptionLocalizations({ 'zh-CN': '选择挑战对象' }).setRequired(true)))
    .addSubcommand(s => s.setName('group').setNameLocalizations({ 'zh-CN': '多人' }).setDescription('创建多人轮盘桌').setDescriptionLocalizations({ 'zh-CN': '创建多人轮盘桌' }))
    .addSubcommand(s => s.setName('join').setNameLocalizations({ 'zh-CN': '加入' }).setDescription('加入当前多人轮盘桌').setDescriptionLocalizations({ 'zh-CN': '加入当前多人轮盘桌' }))
    .addSubcommand(s => s.setName('config').setNameLocalizations({ 'zh-CN': '配置' }).setDescription('配置本服务器').setDescriptionLocalizations({ 'zh-CN': '配置本服务器轮盘规则' }).addIntegerOption(o => o.setName('timeout').setNameLocalizations({ 'zh-CN': '禁言分钟' }).setDescription('禁言分钟数').setDescriptionLocalizations({ 'zh-CN': '失败后的禁言分钟数' }).setMinValue(1).setMaxValue(1440).setRequired(true)))
].map(c => c.toJSON());

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const cfg = guild => configs.get(guild) ?? defaultConfig;
const activePenalty = id => (penalties.get(id) ?? 0) > Date.now();
const capacity = n => 2 * n + 2;
const shots = n => Math.max(1, Math.floor(capacity(n) / 6));

function controls(game) {
  const row = new ActionRowBuilder();
  if (game.started) return row.addComponents(new ButtonBuilder().setCustomId(`roulette_pull|${game.id}`).setLabel('扣动扳机').setStyle(ButtonStyle.Danger));
  if (game.mode === 'duel') return row.addComponents(
    new ButtonBuilder().setCustomId(`roulette_accept|${game.id}`).setLabel('接受挑战').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`roulette_cancel|${game.id}`).setLabel('取消邀请').setStyle(ButtonStyle.Secondary)
  );
  return row.addComponents(
    new ButtonBuilder().setCustomId(`roulette_join|${game.id}`).setLabel('加入桌子').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`roulette_start|${game.id}`).setLabel('开始游戏').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`roulette_cancel|${game.id}`).setLabel('取消桌子').setStyle(ButtonStyle.Secondary)
  );
}

function render(game) {
  const c = cfg(game.guildId);
  return new EmbedBuilder().setTitle('🎲 俄罗斯轮盘').setColor(0xc0392b)
    .setDescription(`玩家：${game.players.map(p => `<@${p}>`).join('、') || '暂无'}\n弹容量：${capacity(Math.max(2, game.players.length))} 格｜爆响数：${shots(Math.max(2, game.players.length))}\n回合：${game.players[game.turn] ? `<@${game.players[game.turn]}>` : '等待加入'}${game.started && game.turnDeadline ? `\n⏳ 本回合自动扣动扳机：<t:${Math.floor(game.turnDeadline / 1000)}:R>（到时仍按弹仓结果判定）` : ''}\n\n接受后不能中途退出；爆响者将被禁言 **${c.timeoutMinutes} 分钟**，并在惩罚期间不能参加其他娱乐游戏。`)
    .setFooter({ text: game.started ? '已开始：轮到当前玩家扣动扳机' : '等待玩家加入' });
}

async function register() {
  const rest = new REST({ version: '10' }).setToken(token);
  if (guildId) await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: commands });
  else await rest.put(Routes.applicationCommands(clientId), { body: commands });
}

client.once('ready', () => console.log(`Logged in as ${client.user.tag}`));
client.on('interactionCreate', async i => {
  if (i.isChatInputCommand() && ['roulette', '轮盘'].includes(i.commandName)) {
    const rawSub = i.options.getSubcommand();
    const sub = ({ '单挑': 'duel', '多人': 'group', '加入': 'join', '配置': 'config' })[rawSub] ?? rawSub;
    if (sub === 'config') {
      if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return i.reply({ content: '只有服务器管理员可以修改配置。', ephemeral: true });
      const timeoutOptionName = i.options.data.find(option => option.type === 4)?.name ?? 'timeout';
      const timeout = i.options.getInteger(timeoutOptionName);
      configs.set(i.guildId, { ...cfg(i.guildId), timeoutMinutes: timeout });
      return i.reply(`✅ 本服务器禁言时长已设置为 ${timeout} 分钟。`);
    }
    if (activePenalty(i.user.id)) return i.reply({ content: '⛔ 你仍在惩罚期间，不能参加其他娱乐游戏。', ephemeral: true });
    if (sub === 'duel' || sub === 'group') {
      if (games.has(i.channelId)) return i.reply({ content: '本频道已有进行中的轮盘桌。', ephemeral: true });
      const opponentOptionName = i.options.data.find(option => option.type === 6)?.name ?? 'opponent';
      const opponent = sub === 'duel' ? i.options.getUser(opponentOptionName) : null;
      if (opponent && opponent.id === i.user.id) return i.reply({ content: '不能挑战自己。', ephemeral: true });
      if (opponent && activePenalty(opponent.id)) return i.reply({ content: '对方仍在惩罚期间，不能参加游戏。', ephemeral: true });
      const game = { id: `${i.guildId}:${i.channelId}`, guildId: i.guildId, channelId: i.channelId, hostId: i.user.id, opponentId: opponent?.id, players: opponent ? [i.user.id, opponent.id] : [i.user.id], turn: 0, started: false, accepted: false, pulls: 0, mode: sub };
      games.set(i.channelId, game);
      const message = await i.reply({ embeds: [render(game)], components: [controls(game)], fetchReply: true });
      game.messageId = message.id;
      const c = cfg(i.guildId);
      game.expiry = setTimeout(async () => { if (games.get(i.channelId) === game && !game.started && !game.accepted) { games.delete(i.channelId); try { await message.edit({ embeds: [new EmbedBuilder().setTitle('⌛ 邀请已结束').setDescription('5 分钟内未开始，邀请自动失效。')], components: [] }); } catch {} } }, c.joinSeconds * 1000);
      return;
    }
    if (sub === 'join') return join(i, games.get(i.channelId));
  }
  if (!i.isButton()) return;
  const [action, ...idParts] = i.customId.split('|'); const id = idParts.join('|'); const game = [...games.values()].find(g => g.id === id);
  if (!game) return i.reply({ content: '这局已经结束或不存在。', ephemeral: true });
  if (activePenalty(i.user.id)) return i.reply({ content: '⛔ 你仍在惩罚期间，不能参加其他娱乐游戏。', ephemeral: true });
  if (action === 'roulette_cancel') {
    if (i.user.id !== game.hostId) return i.reply({ content: '只有发起者可以取消。', ephemeral: true });
    clearTimeout(game.expiry); games.delete(game.channelId);
    return i.update({ embeds: [new EmbedBuilder().setTitle('已取消').setDescription('本局邀请/牌桌已由发起者取消。')], components: [] });
  }
  if (action === 'roulette_accept') {
    if (game.mode !== 'duel' || i.user.id !== game.opponentId) return i.reply({ content: '只有被挑战者可以接受。', ephemeral: true });
    game.accepted = true; clearTimeout(game.expiry); game.started = true; scheduleTurn(game);
    return i.update({ embeds: [render(game)], components: [controls(game)] });
  }
  if (action === 'roulette_start') {
    if (i.user.id !== game.hostId) return i.reply({ content: '只有发起者可以开始。', ephemeral: true });
    if (game.players.length < 3) return i.reply({ content: '多人模式至少需要 3 名玩家。', ephemeral: true });
    clearTimeout(game.expiry); game.started = true; scheduleTurn(game);
    return i.update({ embeds: [render(game)], components: [controls(game)] });
  }
  if (action === 'roulette_join') return join(i, game);
  if (action === 'roulette_pull') return pull(i, game);
});

async function join(i, game) {
  if (!game) return i.reply({ content: '当前没有轮盘桌。', ephemeral: true });
  if (game.started) return i.reply({ content: '本局已经开始，不能中途加入。', ephemeral: true });
  if (game.players.includes(i.user.id)) return i.reply({ content: '你已经在桌上了。', ephemeral: true });
  if (game.players.length >= cfg(game.guildId).maxPlayers) return i.reply({ content: '玩家人数已满。', ephemeral: true });
  game.players.push(i.user.id);
  const payload = { embeds: [render(game)], components: [controls(game)] };
  return i.isButton() ? i.update(payload) : i.reply(payload);
}

async function pull(i, game) {
  if (game.players[game.turn] !== i.user.id) return i.reply({ content: '还没轮到你。', ephemeral: true });
  await i.deferUpdate();
  return resolveShot(game, i.user.id, i, false);
}

async function resolveShot(game, playerId, interaction = null, automatic = false) {
  if (games.get(game.channelId) !== game || !game.started || game.players[game.turn] !== playerId) return;
  clearTurnTimer(game);
  const total = capacity(Math.max(2, game.players.length));
  const remainingBullets = Math.max(1, shots(game.players.length) - game.pulls);
  const remainingChambers = Math.max(1, total - game.pulls);
  game.pulls++;
  const boom = Math.random() < remainingBullets / remainingChambers;

  if (!boom) {
    game.turn = (game.turn + 1) % game.players.length;
    scheduleTurn(game);
    const embed = render(game).setDescription(`${render(game).data.description}\n\n${automatic ? '⏱️ 超时自动扣动扳机：' : ''}咔哒……空膛！`);
    if (interaction) await interaction.editReply({ embeds: [embed], components: [controls(game)] });
    else {
      const channel = await client.channels.fetch(game.channelId);
      const message = await channel.messages.fetch(game.messageId);
      await message.edit({ embeds: [embed], components: [controls(game)] });
    }
    return;
  }

  const minutes = cfg(game.guildId).timeoutMinutes;
  penalties.set(playerId, Date.now() + minutes * 60000);
  let result = `💥 爆响！<@${playerId}> 输掉了这局。`;
  if (automatic) result = `⏱️ 超时自动扣动扳机！\n${result}`;
  try {
    const guild = client.guilds.cache.get(game.guildId) ?? await client.guilds.fetch(game.guildId);
    const member = await guild.members.fetch(playerId);
    if (member.moderatable) { await member.timeout(minutes * 60000, automatic ? '轮盘回合超时后自动开枪命中' : '俄罗斯轮盘娱乐局失败'); result += `\n已禁言 ${minutes} 分钟。`; }
    else result += '\n⚠️ Bot 缺少权限，无法执行禁言。';
  } catch { result += '\n⚠️ Bot 缺少权限，无法执行禁言。'; }
  clearTurnTimer(game);
  clearTimeout(game.expiry);
  games.delete(game.channelId);
  const embed = new EmbedBuilder().setTitle('💥 本局结束').setColor(0x7f0000).setDescription(`${result}\n\n受罚期间不能参加其他娱乐游戏。`);
  if (interaction) await interaction.editReply({ embeds: [embed], components: [] });
  else {
    const channel = await client.channels.fetch(game.channelId);
    const message = await channel.messages.fetch(game.messageId);
    await message.edit({ embeds: [embed], components: [] });
  }
}

await register();
await client.login(token);
