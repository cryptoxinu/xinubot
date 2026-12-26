-- A tracker that the owner has stopped, or that has ended: its rows stay, and no sentence becomes a row of it (R-454).
ALTER TABLE collections ADD COLUMN put_away_at INTEGER;
-- When the owner was asked whether they still keep it, and on which card.
ALTER TABLE collections ADD COLUMN asked_at INTEGER;
ALTER TABLE collections ADD COLUMN asked_card TEXT;
