-- For a site made before 2026-12-22 (run once, before deploying the new version).
-- optional country chosen by the player when saving a name (ISO code, shown as a flag)
ALTER TABLE scores ADD COLUMN cc TEXT;
-- one place per device on the leaderboard: a keyed hash of a random id kept by the browser
ALTER TABLE scores ADD COLUMN dev TEXT;
