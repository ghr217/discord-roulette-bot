import pg from 'pg';

const { Pool } = pg;
const databaseUrl = process.env.DATABASE_URL?.trim();

const DEFAULT_GUILD_CONFIG = { timeoutMinutes: 5, maxPlayers: 8, joinSeconds: 300, turnSeconds: 60 };
const DEFAULT_PROFILE = { points: 0, wins: 0, losses: 0, streak: 0, bestStreak: 0, themeId: 'classic', penaltyUntil: 0 };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS guild_configs (
  guild_id TEXT PRIMARY KEY,
  timeout_minutes INTEGER NOT NULL DEFAULT 5,
  max_players INTEGER NOT NULL DEFAULT 8,
  join_seconds INTEGER NOT NULL DEFAULT 300,
  turn_seconds INTEGER NOT NULL DEFAULT 60,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS user_profiles (
  user_id TEXT PRIMARY KEY,
  points INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  theme_id TEXT NOT NULL DEFAULT 'classic',
  penalty_until BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS games (
  game_id TEXT PRIMARY KEY,
  guild_id TEXT,
  channel_id TEXT,
  message_id TEXT,
  host_id TEXT,
  mode TEXT NOT NULL,
  variant TEXT NOT NULL DEFAULT 'normal',
  state_data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS game_history (
  id BIGSERIAL PRIMARY KEY,
  game_id TEXT NOT NULL,
  guild_id TEXT,
  channel_id TEXT,
  mode TEXT NOT NULL,
  variant TEXT NOT NULL,
  players JSONB NOT NULL,
  winner_id TEXT,
  loser_id TEXT,
  pulls INTEGER NOT NULL DEFAULT 0,
  report TEXT,
  ended_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS predictions (
  id BIGSERIAL PRIMARY KEY,
  game_id TEXT NOT NULL,
  guild_id TEXT,
  user_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (game_id, user_id),
  UNIQUE (game_id, target_id)
);
CREATE INDEX IF NOT EXISTS idx_game_history_guild ON game_history (guild_id, ended_at DESC);
CREATE INDEX IF NOT EXISTS idx_predictions_game ON predictions (game_id);
`;

export class Store {
  constructor(databaseUrl) {
    const useSsl = Boolean(databaseUrl && !/^postgres(?:ql)?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|\?|$)/i.test(databaseUrl));
    this.pool = databaseUrl ? new Pool({ connectionString: databaseUrl, ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}) }) : null;
    this.enabled = Boolean(this.pool);
    this.memory = {
      configs: new Map(),
      profiles: new Map(),
      games: new Map(),
      history: [],
      predictions: new Map(),
    };
    this.initError = null;
  }

  async init() {
    if (!this.pool) {
      console.log('[db] DATABASE_URL 未设置：使用内存持久化（重启后数据会丢失）。');
      return;
    }
    try {
      await this.pool.query(SCHEMA);
      console.log('[db] PostgreSQL 表结构已就绪。');
    } catch (error) {
      this.initError = error;
      this.enabled = false;
      console.error('[db] 初始化 PostgreSQL 失败，已降级到内存模式：', error.message);
    }
  }

  async close() {
    if (this.pool) await this.pool.end();
  }

  // --- 服务器配置 ---
  memoryConfig(guildId) {
    return { ...DEFAULT_GUILD_CONFIG, ...(this.memory.configs.get(guildId) ?? {}) };
  }

  async getGuildConfig(guildId) {
    if (!this.enabled) return this.memoryConfig(guildId);
    const { rows } = await this.pool.query(
      'SELECT timeout_minutes, max_players, join_seconds, turn_seconds FROM guild_configs WHERE guild_id = $1',
      [guildId],
    );
    if (!rows.length) return { ...DEFAULT_GUILD_CONFIG };
    const r = rows[0];
    return {
      timeoutMinutes: r.timeout_minutes,
      maxPlayers: r.max_players,
      joinSeconds: r.join_seconds,
      turnSeconds: r.turn_seconds,
    };
  }

  async saveGuildConfig(guildId, patch) {
    const current = await this.getGuildConfig(guildId);
    const next = { ...current, ...patch };
    if (!this.enabled) {
      this.memory.configs.set(guildId, next);
      return next;
    }
    await this.pool.query(
      `INSERT INTO guild_configs (guild_id, timeout_minutes, max_players, join_seconds, turn_seconds)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (guild_id) DO UPDATE SET
         timeout_minutes = EXCLUDED.timeout_minutes,
         max_players = EXCLUDED.max_players,
         join_seconds = EXCLUDED.join_seconds,
         turn_seconds = EXCLUDED.turn_seconds,
         updated_at = now()`,
      [guildId, next.timeoutMinutes, next.maxPlayers, next.joinSeconds, next.turnSeconds],
    );
    return next;
  }

  // --- 用户档案 / 积分 / 皮肤 / 惩罚 ---
  memoryProfile(userId) {
    return { ...DEFAULT_PROFILE, ...(this.memory.profiles.get(userId) ?? {}) };
  }

  async getProfile(userId) {
    if (!this.enabled) return this.memoryProfile(userId);
    const { rows } = await this.pool.query(
      'SELECT points, wins, losses, streak, best_streak, theme_id, penalty_until FROM user_profiles WHERE user_id = $1',
      [userId],
    );
    if (!rows.length) return { ...DEFAULT_PROFILE };
    const r = rows[0];
    return {
      points: r.points,
      wins: r.wins,
      losses: r.losses,
      streak: r.streak,
      bestStreak: r.best_streak,
      themeId: r.theme_id,
      penaltyUntil: Number(r.penalty_until) || 0,
    };
  }

  async getProfiles(userIds) {
    const unique = [...new Set(userIds)];
    if (!unique.length) return new Map();
    const result = new Map();
    if (!this.enabled) {
      for (const id of unique) result.set(id, this.memoryProfile(id));
      return result;
    }
    const { rows } = await this.pool.query(
      'SELECT user_id, points, wins, losses, streak, best_streak, theme_id, penalty_until FROM user_profiles WHERE user_id = ANY($1::text[])',
      [unique],
    );
    for (const r of rows) {
      result.set(r.user_id, {
        points: r.points,
        wins: r.wins,
        losses: r.losses,
        streak: r.streak,
        bestStreak: r.best_streak,
        themeId: r.theme_id,
        penaltyUntil: Number(r.penalty_until) || 0,
      });
    }
    for (const id of unique) if (!result.has(id)) result.set(id, { ...DEFAULT_PROFILE });
    return result;
  }

  async setTheme(userId, themeId) {
    if (!this.enabled) {
      const next = { ...this.memoryProfile(userId), themeId };
      this.memory.profiles.set(userId, next);
      return next;
    }
    const { rows } = await this.pool.query(
      `INSERT INTO user_profiles (user_id, theme_id) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET theme_id = EXCLUDED.theme_id, updated_at = now()
       RETURNING points, wins, losses, streak, best_streak, theme_id, penalty_until`,
      [userId, themeId],
    );
    return this.mapProfile(rows[0]);
  }

  async setPenalty(userId, until) {
    if (!this.enabled) {
      const next = { ...this.memoryProfile(userId), penaltyUntil: until };
      this.memory.profiles.set(userId, next);
      return next;
    }
    const { rows } = await this.pool.query(
      `INSERT INTO user_profiles (user_id, penalty_until) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET penalty_until = EXCLUDED.penalty_until, updated_at = now()
       RETURNING points, wins, losses, streak, best_streak, theme_id, penalty_until`,
      [userId, String(until)],
    );
    return this.mapProfile(rows[0]);
  }

  mapProfile(r) {
    return {
      points: r.points,
      wins: r.wins,
      losses: r.losses,
      streak: r.streak,
      bestStreak: r.best_streak,
      themeId: r.theme_id,
      penaltyUntil: Number(r.penalty_until) || 0,
    };
  }

  /**
   * 一局结束时统一结算积分与战绩，全程不产生负数积分。
   * winners: 玩家 ID 数组；losers: 玩家 ID 数组；correctPredictors: 猜中爆响者的观众 ID 数组。
   */
  async recordResult({ winnerIds, loserIds, correctPredictors, winnerPoints, predictionPoints }) {
    const allIds = [...new Set([...winnerIds, ...loserIds, ...correctPredictors])];
    const winners = new Set(winnerIds);
    const losers = new Set(loserIds);
    const predictors = new Set(correctPredictors);
    const delta = new Map();
    const add = (id, points) => delta.set(id, (delta.get(id) ?? 0) + points);
    for (const id of winners) add(id, winnerPoints);
    for (const id of predictors) add(id, predictionPoints);
    if (!this.enabled) {
      for (const id of allIds) {
        const p = this.memoryProfile(id);
        const gain = delta.get(id) ?? 0;
        const win = winners.has(id);
        const loss = losers.has(id);
        const streak = win ? p.streak + 1 : loss ? 0 : p.streak;
        this.memory.profiles.set(id, {
          ...p,
          points: p.points + gain,
          wins: p.wins + (win ? 1 : 0),
          losses: p.losses + (loss ? 1 : 0),
          streak,
          bestStreak: Math.max(p.bestStreak, streak),
        });
      }
      return delta;
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT user_id FROM user_profiles WHERE user_id = ANY($1::text[]) FOR UPDATE', [allIds]);
      for (const id of allIds) {
        const gain = delta.get(id) ?? 0;
        const win = winners.has(id) ? 1 : 0;
        const loss = losers.has(id) ? 1 : 0;
        await client.query(
          `INSERT INTO user_profiles (user_id, points, wins, losses, streak, best_streak)
           VALUES ($1, $2, $3, $4, CASE WHEN $3 = 1 THEN 1 WHEN $4 = 1 THEN 0 ELSE 0 END,
                   CASE WHEN $3 = 1 THEN 1 ELSE 0 END)
           ON CONFLICT (user_id) DO UPDATE SET
             points = user_profiles.points + EXCLUDED.points,
             wins = user_profiles.wins + EXCLUDED.wins,
             losses = user_profiles.losses + EXCLUDED.losses,
             streak = CASE WHEN EXCLUDED.wins = 1 THEN user_profiles.streak + 1
                           WHEN EXCLUDED.losses = 1 THEN 0 ELSE user_profiles.streak END,
             best_streak = GREATEST(user_profiles.best_streak,
               CASE WHEN EXCLUDED.wins = 1 THEN user_profiles.streak + 1 ELSE user_profiles.streak END),
             updated_at = now()`,
          [id, gain, win, loss],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return delta;
  }

  // --- 进行中的牌桌 ---
  async listGames() {
    if (!this.enabled) return [...this.memory.games.values()];
    const { rows } = await this.pool.query('SELECT state_data FROM games');
    return rows.map(r => r.state_data);
  }

  async saveGame(game) {
    if (!this.enabled) {
      this.memory.games.set(game.id, structuredClone(game));
      return;
    }
    await this.pool.query(
      `INSERT INTO games (game_id, guild_id, channel_id, message_id, host_id, mode, variant, state_data)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       ON CONFLICT (game_id) DO UPDATE SET
         message_id = EXCLUDED.message_id,
         state_data = EXCLUDED.state_data,
         updated_at = now()`,
      [game.id, game.guildId, game.channelId, game.messageId ?? null, game.hostId, game.mode, game.variant, JSON.stringify(game)],
    );
  }

  async deleteGame(gameId) {
    if (!this.enabled) {
      this.memory.games.delete(gameId);
      return;
    }
    await this.pool.query('DELETE FROM games WHERE game_id = $1', [gameId]);
  }

  // --- 赛后战报 ---
  async saveHistory(entry) {
    if (!this.enabled) {
      this.memory.history.unshift({ ...entry, id: this.memory.history.length + 1 });
      if (this.memory.history.length > 200) this.memory.history.length = 200;
      return;
    }
    await this.pool.query(
      `INSERT INTO game_history (game_id, guild_id, channel_id, mode, variant, players, winner_id, loser_id, pulls, report)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)`,
      [entry.gameId, entry.guildId, entry.channelId, entry.mode, entry.variant, JSON.stringify(entry.players),
        entry.winnerId ?? null, entry.loserId ?? null, entry.pulls ?? 0, entry.report ?? null],
    );
  }

  async recentHistory(guildId, limit = 5) {
    if (!this.enabled) return this.memory.history.filter(h => h.guildId === guildId).slice(0, limit);
    const { rows } = await this.pool.query(
      'SELECT * FROM game_history WHERE guild_id = $1 ORDER BY ended_at DESC LIMIT $2',
      [guildId, limit],
    );
    return rows;
  }

  // --- 观众竞猜 ---
  async addPrediction(gameId, guildId, userId, targetId) {
    if (!this.enabled) {
      let map = this.memory.predictions.get(gameId);
      if (!map) { map = new Map(); this.memory.predictions.set(gameId, map); }
      for (const [existingUser, existingTarget] of map) {
        if (existingUser === userId) return 'already';
        if (existingTarget === targetId) return 'taken';
      }
      map.set(userId, targetId);
      return 'ok';
    }
    try {
      const dup = await this.pool.query('SELECT target_id FROM predictions WHERE game_id = $1 AND user_id = $2', [gameId, userId]);
      if (dup.rows.length) return 'already';
      const taken = await this.pool.query('SELECT user_id FROM predictions WHERE game_id = $1 AND target_id = $2', [gameId, targetId]);
      if (taken.rows.length) return 'taken';
      await this.pool.query('INSERT INTO predictions (game_id, guild_id, user_id, target_id) VALUES ($1, $2, $3, $4)',
        [gameId, guildId, userId, targetId]);
      return 'ok';
    } catch (error) {
      if (error.code === '23505') return 'taken';
      throw error;
    }
  }

  async getPredictions(gameId) {
    if (!this.enabled) return [...(this.memory.predictions.get(gameId)?.entries() ?? [])].map(([userId, targetId]) => ({ user_id: userId, target_id: targetId }));
    const { rows } = await this.pool.query('SELECT user_id, target_id FROM predictions WHERE game_id = $1', [gameId]);
    return rows;
  }

  async getCorrectPredictors(gameId, targetId) {
    if (!targetId) return [];
    const predictions = await this.getPredictions(gameId);
    return predictions.filter(p => p.target_id === targetId).map(p => p.user_id);
  }

  async clearUserPrediction(gameId, userId) {
    if (!this.enabled) {
      this.memory.predictions.get(gameId)?.delete(userId);
      return;
    }
    await this.pool.query('DELETE FROM predictions WHERE game_id = $1 AND user_id = $2', [gameId, userId]);
  }

  async clearPredictions(gameId) {
    if (!this.enabled) { this.memory.predictions.delete(gameId); return; }
    await this.pool.query('DELETE FROM predictions WHERE game_id = $1', [gameId]);
  }

  // --- 积分排行榜 ---
  async leaderboard(guildId, limit = 10) {
    if (!this.enabled) {
      return [...this.memory.profiles.entries()]
        .map(([userId, profile]) => ({ user_id: userId, ...profile }))
        .sort((a, b) => b.points - a.points || b.wins - a.wins)
        .slice(0, limit);
    }
    const { rows } = await this.pool.query(
       `SELECT user_id, points, wins, losses, streak, best_streak, theme_id
        FROM user_profiles
        WHERE user_id IN (
          SELECT DISTINCT jsonb_array_elements_text(players)
          FROM game_history WHERE guild_id = $1
        )
           OR user_id IN (SELECT DISTINCT user_id FROM predictions WHERE guild_id = $1)
       ORDER BY points DESC, wins DESC, user_id ASC
       LIMIT $2`,
      [guildId, limit],
    );
    return rows;
  }
}

export default new Store(databaseUrl);
export { DEFAULT_GUILD_CONFIG, DEFAULT_PROFILE };
