-- Recount the games per mode and score from plays (safe to run at any time).
DELETE FROM hist;
INSERT INTO hist (mode, score, n) SELECT mode, score, COUNT(*) FROM plays GROUP BY mode, score;
