-- every finished game (for "you rank #N of M games")
CREATE TABLE IF NOT EXISTS plays (id INTEGER PRIMARY KEY, mode TEXT NOT NULL, score INTEGER NOT NULL, correct INTEGER NOT NULL, d TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS plays_mode_score ON plays(mode, score);
-- named leaderboard entries (players who typed their name)
CREATE TABLE IF NOT EXISTS scores (id INTEGER PRIMARY KEY, mode TEXT NOT NULL, name TEXT NOT NULL, score INTEGER NOT NULL, correct INTEGER, d TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS scores_mode_score ON scores(mode, score DESC, id);
-- one row per finished game token: its result, and whether a name was saved for it
CREATE TABLE IF NOT EXISTS tokens (id TEXT PRIMARY KEY, mode TEXT, score INTEGER, correct INTEGER, saved INTEGER NOT NULL DEFAULT 0);
-- counters and caches (visitors, leaderboard, daily stats)
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);

-- anonymous error counts per day, kind and browser family (no IP, no full user agent)
CREATE TABLE IF NOT EXISTS errs (d TEXT NOT NULL, k TEXT NOT NULL, m TEXT NOT NULL, ua TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (d, k, m, ua));

-- games in progress / finished: the server's own copy of the songs, answers and score
CREATE TABLE IF NOT EXISTS games (id TEXT PRIMARY KEY, mode TEXT NOT NULL, qs TEXT NOT NULL, res TEXT NOT NULL,
  cur INTEGER NOT NULL DEFAULT 0, score INTEGER NOT NULL DEFAULT 0, correct INTEGER NOT NULL DEFAULT 0,
  last INTEGER NOT NULL, swaps INTEGER NOT NULL DEFAULT 0, counted INTEGER NOT NULL DEFAULT 0,
  saved INTEGER NOT NULL DEFAULT 0, started INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS games_started ON games (started);

-- link each counted game and named score to the game's detail (added after launch)
ALTER TABLE plays ADD COLUMN game TEXT;
ALTER TABLE scores ADD COLUMN game TEXT;

-- custom (practice) games: their settings, and wrong guesses used on the current clip
ALTER TABLE games ADD COLUMN opts TEXT;
ALTER TABLE games ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;

-- one clip at a time: whether the current clip has been handed to the page (its clock starts then)
ALTER TABLE games ADD COLUMN sent INTEGER NOT NULL DEFAULT 1;

-- counted games per mode and score: a game's rank without reading every game. Rebuilt from plays by
-- rebuild-hist.sql (safe to run at any time, e.g. in doubt)
CREATE TABLE IF NOT EXISTS hist (mode TEXT NOT NULL, score INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (mode, score));
-- names protected by a secret code chosen by the player: only a keyed hash of the code is kept
CREATE TABLE IF NOT EXISTS names (name TEXT PRIMARY KEY, h TEXT NOT NULL, d TEXT NOT NULL);

-- optional country chosen by the player when saving a name (ISO code, shown as a flag)
ALTER TABLE scores ADD COLUMN cc TEXT;

-- one place per device on the leaderboard: a keyed hash of a random id kept by the browser
ALTER TABLE scores ADD COLUMN dev TEXT;
