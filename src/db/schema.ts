/**
 * SQLite schema definitions for backlogged
 */

export const schema = `
-- games table: cached game data from IGDB
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  igdb_id INTEGER UNIQUE NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  summary TEXT,
  storyline TEXT,
  cover_url TEXT,
  release_date INTEGER,
  rating REAL,
  rating_count INTEGER,
  genres TEXT DEFAULT '[]',
  themes TEXT DEFAULT '[]',
  platforms TEXT DEFAULT '[]',
  game_modes TEXT DEFAULT '[]',
  similar_games TEXT DEFAULT '[]',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- expanded game data can be filled independently of personal library fields
CREATE TABLE IF NOT EXISTS game_metadata (
  game_id INTEGER PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
  payload TEXT NOT NULL CHECK (json_valid(payload))
);

-- library table: user's game collection
CREATE TABLE IF NOT EXISTS library (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('backlog', 'playing', 'played', 'dropped', 'wishlist', 'skipped')),
  user_rating REAL CHECK (user_rating >= 1 AND user_rating <= 10),
  notes TEXT,
  progress TEXT CHECK (progress IN ('tried', 'abandoned', 'drifted', 'finished', 'replayed')),
  hours_played REAL,
  completed_at TEXT,
  started_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(game_id)
);

-- categories table: custom tags/lists
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  color TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- game_categories table: many-to-many relationship
CREATE TABLE IF NOT EXISTS game_categories (
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (game_id, category_id)
);

-- recommendation_log table: track AI suggestions
CREATE TABLE IF NOT EXISTS recommendation_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  recommended_at TEXT DEFAULT CURRENT_TIMESTAMP,
  context TEXT,
  response TEXT CHECK (response IN ('accepted', 'rejected', 'played', 'maybe_later')),
  responded_at TEXT
);

-- indexes for common queries
CREATE INDEX IF NOT EXISTS idx_games_igdb_id ON games(igdb_id);
CREATE INDEX IF NOT EXISTS idx_games_name ON games(name);
CREATE INDEX IF NOT EXISTS idx_library_status ON library(status);
CREATE INDEX IF NOT EXISTS idx_library_user_rating ON library(user_rating);
CREATE INDEX IF NOT EXISTS idx_recommendation_log_game_id ON recommendation_log(game_id);
CREATE INDEX IF NOT EXISTS idx_recommendation_log_response ON recommendation_log(response);
`;

/**
 * tables added after the first schema; every open runs these, so older databases pick them up.
 * comparisons hold Compare votes apart from the ratings they calibrate.
 */
export const additions = `
CREATE TABLE IF NOT EXISTS comparisons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  left_game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  right_game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL CHECK (outcome IN ('left', 'right', 'equal', 'skip')),
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  CHECK (left_game_id <> right_game_id)
);

-- one row per one-off data migration that must never run twice; see src/db/rating-shift.ts
CREATE TABLE IF NOT EXISTS migrations (
  name TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- a library's own preferences, such as the release year Discover starts from
CREATE TABLE IF NOT EXISTS library_settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- every rating as it was before the shift down one point (2 Dec 2026), so the shift can be checked and undone
CREATE TABLE IF NOT EXISTS rating_shift (
  library_id INTEGER PRIMARY KEY,
  game_id INTEGER NOT NULL,
  original_rating REAL NOT NULL,
  original_updated_at TEXT,
  shifted_at TEXT NOT NULL
);
`;

/** columns added to existing tables after the first schema; getDb adds any that a database lacks */
export const columnAdditions = [
  { table: "library", column: "progress", definition: "progress TEXT CHECK (progress IN ('tried', 'abandoned', 'drifted', 'finished', 'replayed'))" },
] as const;

/**
 * default categories to seed the database with
 */
export const defaultCategories = [
  {
    name: "favorites",
    description: "All-time favorite games",
    color: "#f59e0b",
  },
  {
    name: "short-games",
    description: "Games under 10 hours",
    color: "#10b981",
  },
  {
    name: "chill",
    description: "Relaxing, low-stress games",
    color: "#6366f1",
  },
  {
    name: "multiplayer",
    description: "Games to play with friends",
    color: "#ec4899",
  },
  { name: "replay", description: "Worth playing again", color: "#8b5cf6" },
];
