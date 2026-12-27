-- Every account of a site has a browser profile of its own, the first one too, and it is never handed on (change 1340).
-- So nothing happens to the others when one goes. A later migration that makes the table anew carries the index of 0081
-- and no longer this trigger.
DROP TRIGGER accounts_next_of_a_site;

-- The first account of each site was signed in within the profile of its space, which nobody signs in to any more. It asks
-- its owner to sign in once more. The further ones had a profile of their own and go on.
UPDATE accounts SET state = 'needs_sign_in', generation = generation + 1, rev = rev + 1
WHERE kind = 'site' AND origin_url IS NOT NULL AND state = 'ok' AND id = (
  SELECT min(x.id) FROM accounts x
  WHERE x.kind = 'site' AND x.space = accounts.space AND x.origin_url = accounts.origin_url);

-- One that was made by naming the site is seen in Connections from its first moment, and can be removed there.
UPDATE accounts SET config = json_set(config, '$.connection', json_object(
  'service', 'site.address', 'inForce', iif(state = 'ok' OR identity_key IS NOT NULL OR generation > 1, 1, 0),
  'since', created_at, 'deadlines', json_array()))
WHERE kind = 'site' AND origin_url IS NOT NULL AND json_type(config, '$.connection') IS NULL;
UPDATE accounts SET config = json_set(config, '$.connection.reason', 'expired')
WHERE kind = 'site' AND origin_url IS NOT NULL AND state = 'needs_sign_in'
  AND json_extract(config, '$.connection.inForce') > 0 AND json_type(config, '$.connection.reason') IS NULL;

-- In which accounts a run has read, as in 0042, now also by the name that the browser wrote until here: `account:acc_…`.
DROP TRIGGER run_accounts_of_step;
CREATE TRIGGER run_accounts_of_step AFTER DELETE ON steps BEGIN
  INSERT OR IGNORE INTO run_accounts (run_id, account_id, created_at)
  SELECT OLD.run_id, substr(replace(s.value, 'account:', ''), 1, 30), OLD.created_at
  FROM json_each(OLD.labels, '$.privateSources') s
  WHERE s.value GLOB 'acc_*' OR s.value GLOB 'account:acc_*';
END;
