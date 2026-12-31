-- Only the keyed digest of the choices in their displayed order, never the choices themselves.
ALTER TABLE x_holds ADD COLUMN poll_digest TEXT;
CREATE INDEX x_holds_by_intent ON x_holds (intent_id);

-- Earlier text claims may have been polls. Their caption cannot settle them by itself.
UPDATE x_holds SET browser_content = NULL
 WHERE "from" = 'browser' AND state <> 'ended' AND browser_content = 'text';
