-- At the next start each mandate is looked at once more: whether it is for one device or for all, by the same rule as a new
-- one. Which talk asked for the work behind a sheet is worked out by the daemon, not here (policy/mandates/first-look.ts).
INSERT INTO meta (key, value, created_at) VALUES ('mandates_first_look', 'whose', 0)
ON CONFLICT (key) DO UPDATE SET value = excluded.value;
