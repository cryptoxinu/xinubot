-- Two accounts at one site in one space are allowed (R-377, point 6), so a site is no longer the name of one row. Which
-- person a row is stands in `identity_key`, and that stays unique. A later migration that makes the table anew carries
-- this index and this trigger.
DROP INDEX accounts_one_site;
CREATE INDEX accounts_of_a_site ON accounts (space, origin_url) WHERE kind = 'site';

-- The first account of a site works in the browser folder of its space, and each further one in a folder of its own. When
-- the first goes, the next one takes its folder, where somebody else may still be signed in. So nobody counts as signed in
-- there until the owner has done it again.
CREATE TRIGGER accounts_next_of_a_site AFTER DELETE ON accounts WHEN OLD.kind = 'site' AND OLD.origin_url IS NOT NULL
BEGIN
  UPDATE accounts SET state = 'needs_sign_in', generation = generation + 1, rev = rev + 1
  WHERE state = 'ok' AND id > OLD.id AND id = (
    SELECT min(id) FROM accounts WHERE kind = 'site' AND space = OLD.space AND origin_url = OLD.origin_url);
END;
