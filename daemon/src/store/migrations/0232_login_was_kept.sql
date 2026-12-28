-- Whether the login of a sign-in that worked went into the vault (L18a, rule 29). Whoever asks once more hears the same. It
-- is known a moment after the sign-in has its outcome, and it is written with the entry of the vault, both or neither. So
-- the rule that nothing of a sign-in changes after its end names the columns of the sign-in itself.
ALTER TABLE sign_ins ADD COLUMN was_kept INTEGER NOT NULL DEFAULT 0
  CHECK (was_kept = 0 OR (was_kept = 1 AND is_to_keep = 1 AND outcome IS 'ok'));
DROP TRIGGER sign_ins_end_once;
CREATE TRIGGER sign_ins_end_once BEFORE UPDATE OF id, account_id, card_id, device_id, run_id, lease_id, document, binding,
  generation, stages, codes, is_to_keep, phase, outcome, ends_at, created_at, ended_at ON sign_ins WHEN OLD.phase = 'over'
BEGIN SELECT RAISE (ABORT, 'a sign-in has one outcome'); END;
CREATE TRIGGER sign_ins_kept_once BEFORE UPDATE OF was_kept ON sign_ins WHEN OLD.was_kept = 1
BEGIN SELECT RAISE (ABORT, 'a login is kept once'); END;
