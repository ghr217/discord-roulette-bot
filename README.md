# Discord Roulette Bot

A Discord.js v14 bot for a consent-based Russian roulette mini-game. It supports duel invitations and multiplayer tables, with a five-minute lobby expiry and a 60-second turn timer. On timeout the bot actually pulls once; an empty chamber passes play to the next member, while a hit ends the game and applies the configured Discord Timeout.

## Commands

On clients using Simplified Chinese, Discord displays localized command names:

- `/轮盘 单挑 对手:@用户` — invite a player. The invitee must accept within five minutes.
- `/轮盘 多人` — create a multiplayer table (3–8 players).
- `/轮盘 加入` — join the current table in the channel.
- `/轮盘 配置 禁言分钟:<1–1440>` — set this server's timeout duration (Manage Server permission required).

The English command names remain available in Discord's command schema for other client locales.

## Required bot permissions

- View Channels, Send Messages, Embed Links, Use Application Commands
- Moderate Members (to apply the timeout)

Keep the bot's role above the roles of members it may time out. If Discord refuses moderation, the bot announces `Bot 缺少权限` and does not retry.

## Run locally

Use Node.js 20 or newer:

```sh
npm install
npm start
```

Configure these environment variables first:

| Variable | Required | Purpose |
| --- | --- | --- |
| `DISCORD_TOKEN` | yes | Bot token; keep it secret and never commit it |
| `DISCORD_CLIENT_ID` | yes | Discord application ID |
| `DISCORD_GUILD_ID` | no | Register commands to one test server; omit for global registration |

## Notes

- Lobby state, server settings, and penalty participation state are held in memory and reset when the process restarts.
- Only one game may be active per text channel; separate channels can host games at the same time.
- The game is fictional and uses no real-world weapon or dangerous action.
