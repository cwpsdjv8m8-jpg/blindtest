-- For a site created from this template before 2026-12-20 (a new site only needs schema.sql).
-- Run once on the live database BEFORE deploying the new version (the new worker needs all of this):
--   npx wrangler d1 execute <database> --remote --file migrate-2026-12-20.sql
-- then, right after deploying:  ... --file rebuild-hist.sql
ALTER TABLE games ADD COLUMN sent INTEGER NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS hist (mode TEXT NOT NULL, score INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (mode, score));
CREATE TABLE IF NOT EXISTS names (name TEXT PRIMARY KEY, h TEXT NOT NULL, d TEXT NOT NULL);
DELETE FROM hist;
INSERT INTO hist (mode, score, n) SELECT mode, score, COUNT(*) FROM plays GROUP BY mode, score;
