import { SlashCommandBuilder } from 'discord.js';
import { THEMES, THEME_IDS } from './themes.js';

export const VARIANTS = {
  normal: { label: '经典', emoji: '🎯', desc: '标准规则' },
  crazy: { label: '疯狂', emoji: '🌀', desc: '弹容量翻倍、爆响率提升，积分 ×2' },
  reverse: { label: '反转', emoji: '🔄', desc: '每回合结束后轮转方向反转（不跳过玩家）' },
  mystery: { label: '盲盒', emoji: '📦', desc: '每回合随机触发一种趣味效果' },
};
export const ROULETTE_VARIANTS = ['normal', 'crazy', 'reverse', 'mystery'];

export function buildCommands() {
  return [
    new SlashCommandBuilder()
      .setName('roulette').setNameLocalizations({ 'zh-CN': '轮盘' })
      .setDescription('Russian roulette').setDescriptionLocalizations({ 'zh-CN': '俄罗斯轮盘游戏' })
      .addSubcommand(s => s.setName('duel').setNameLocalizations({ 'zh-CN': '单挑' })
        .setDescription('Challenge a player to a duel').setDescriptionLocalizations({ 'zh-CN': '邀请一名玩家进行单挑' })
        .addUserOption(o => o.setName('opponent').setNameLocalizations({ 'zh-CN': '对手' }).setDescription('Opponent (omit when open is enabled)').setDescriptionLocalizations({ 'zh-CN': '挑战对象（开启「开放加入」时可不填）' }))
        .addStringOption(o => o.setName('variant').setNameLocalizations({ 'zh-CN': '模式' }).setDescription('Game mode').setDescriptionLocalizations({ 'zh-CN': '玩法模式' })
          .addChoices(...ROULETTE_VARIANTS.map(id => ({ name: VARIANTS[id].label, name_localizations: { 'zh-CN': VARIANTS[id].label }, value: id }))))
        .addBooleanOption(o => o.setName('open').setNameLocalizations({ 'zh-CN': '开放加入' }).setDescription('Let anyone join as your opponent').setDescriptionLocalizations({ 'zh-CN': '不指定对手，让任何人都能加入和你单挑' })))
      .addSubcommand(s => s.setName('group').setNameLocalizations({ 'zh-CN': '多人' })
        .setDescription('Create a group table').setDescriptionLocalizations({ 'zh-CN': '创建多人轮盘桌' })
        .addStringOption(o => o.setName('variant').setNameLocalizations({ 'zh-CN': '模式' }).setDescription('Game mode').setDescriptionLocalizations({ 'zh-CN': '玩法模式' })
          .addChoices(...ROULETTE_VARIANTS.map(id => ({ name: VARIANTS[id].label, name_localizations: { 'zh-CN': VARIANTS[id].label }, value: id })))))
      .addSubcommand(s => s.setName('join').setNameLocalizations({ 'zh-CN': '加入' })
        .setDescription('Join the table or an open duel in this channel').setDescriptionLocalizations({ 'zh-CN': '加入当前多人牌桌或开放单挑' }))
      .addSubcommand(s => s.setName('predict').setNameLocalizations({ 'zh-CN': '竞猜' })
        .setDescription('Guess who will lose (spectators)').setDescriptionLocalizations({ 'zh-CN': '观众竞猜哪位玩家会中弹' })
        .addUserOption(o => o.setName('player').setNameLocalizations({ 'zh-CN': '玩家' }).setDescription('Player to lose').setDescriptionLocalizations({ 'zh-CN': '你认为会中弹的玩家' }).setRequired(true)))
      .addSubcommand(s => s.setName('config').setNameLocalizations({ 'zh-CN': '配置' })
        .setDescription('Configure this server').setDescriptionLocalizations({ 'zh-CN': '配置本服务器轮盘与传炸弹规则' })
        .addIntegerOption(o => o.setName('timeout').setNameLocalizations({ 'zh-CN': '禁言分钟' }).setDescription('Timeout minutes').setDescriptionLocalizations({ 'zh-CN': '轮盘/传炸弹失败后的禁言分钟数' }).setMinValue(1).setMaxValue(1440))
        .addIntegerOption(o => o.setName('max_players').setNameLocalizations({ 'zh-CN': '人数上限' }).setDescription('Max players').setDescriptionLocalizations({ 'zh-CN': '牌桌最多人数（3-8）' }).setMinValue(3).setMaxValue(8))
        .addIntegerOption(o => o.setName('turn_seconds').setNameLocalizations({ 'zh-CN': '回合秒数' }).setDescription('Turn seconds').setDescriptionLocalizations({ 'zh-CN': '每回合自动开枪倒计时（30-180秒）' }).setMinValue(30).setMaxValue(180)))
      .addSubcommand(s => s.setName('theme').setNameLocalizations({ 'zh-CN': '皮肤' })
        .setDescription('Preview free themes').setDescriptionLocalizations({ 'zh-CN': '预览免费主题皮肤' }))
      .addSubcommand(s => s.setName('settheme').setNameLocalizations({ 'zh-CN': '切换皮肤' })
        .setDescription('Choose a free theme').setDescriptionLocalizations({ 'zh-CN': '免费切换个人皮肤' })
        .addStringOption(o => o.setName('theme').setNameLocalizations({ 'zh-CN': '皮肤' }).setDescription('Theme id').setDescriptionLocalizations({ 'zh-CN': '皮肤 ID' }).setRequired(true)
          .addChoices(...THEME_IDS.map(id => ({ name: THEMES[id].label, name_localizations: { 'zh-CN': THEMES[id].label }, value: id })))))
      .addSubcommand(s => s.setName('points').setNameLocalizations({ 'zh-CN': '积分' })
        .setDescription('View points and stats').setDescriptionLocalizations({ 'zh-CN': '查看个人积分与战绩' })
        .addUserOption(o => o.setName('user').setNameLocalizations({ 'zh-CN': '用户' }).setDescription('User').setDescriptionLocalizations({ 'zh-CN': '要查询的用户' })))
      .addSubcommand(s => s.setName('leaderboard').setNameLocalizations({ 'zh-CN': '排行榜' })
        .setDescription('Top players by points').setDescriptionLocalizations({ 'zh-CN': '本服务器积分排行榜' }))
      .addSubcommand(s => s.setName('help').setNameLocalizations({ 'zh-CN': '帮助' })
        .setDescription('How to play').setDescriptionLocalizations({ 'zh-CN': '查看玩法说明' })),
    new SlashCommandBuilder()
      .setName('rps').setNameLocalizations({ 'zh-CN': '猜拳' })
      .setDescription('Rock paper scissors duel, best of 3').setDescriptionLocalizations({ 'zh-CN': '石头剪刀布单挑，三局两胜' })
      .addSubcommand(s => s.setName('challenge').setNameLocalizations({ 'zh-CN': '挑战' })
        .setDescription('Challenge a player to rock paper scissors').setDescriptionLocalizations({ 'zh-CN': '向一名玩家发起猜拳挑战' })
        .addUserOption(o => o.setName('opponent').setNameLocalizations({ 'zh-CN': '对手' }).setDescription('Opponent (omit when open is enabled)').setDescriptionLocalizations({ 'zh-CN': '挑战对象（开启「开放加入」时可不填）' }))
        .addBooleanOption(o => o.setName('open').setNameLocalizations({ 'zh-CN': '开放加入' }).setDescription('Let anyone accept as your opponent').setDescriptionLocalizations({ 'zh-CN': '不指定对手，让任何人都能应战' })))
      .addSubcommand(s => s.setName('join').setNameLocalizations({ 'zh-CN': '加入' })
        .setDescription('Accept the open rock paper scissors challenge in this channel').setDescriptionLocalizations({ 'zh-CN': '接受当前频道的开放猜拳邀请' }))
      .addSubcommand(s => s.setName('help').setNameLocalizations({ 'zh-CN': '帮助' })
        .setDescription('How to play rock paper scissors').setDescriptionLocalizations({ 'zh-CN': '查看猜拳玩法说明' })),
    new SlashCommandBuilder()
      .setName('bomb').setNameLocalizations({ 'zh-CN': '传炸弹' })
      .setDescription('Pass the bomb').setDescriptionLocalizations({ 'zh-CN': '传炸弹：别让它在你手里爆炸' })
      .addSubcommand(s => s.setName('start').setNameLocalizations({ 'zh-CN': '发起' })
        .setDescription('Start a bomb lobby in this channel').setDescriptionLocalizations({ 'zh-CN': '在当前频道发起传炸弹' }))
      .addSubcommand(s => s.setName('join').setNameLocalizations({ 'zh-CN': '加入' })
        .setDescription('Join the bomb lobby in this channel').setDescriptionLocalizations({ 'zh-CN': '加入当前频道的传炸弹' }))
      .addSubcommand(s => s.setName('help').setNameLocalizations({ 'zh-CN': '帮助' })
        .setDescription('How to play pass the bomb').setDescriptionLocalizations({ 'zh-CN': '查看传炸弹玩法说明' })),
  ].map(c => c.toJSON());
}
