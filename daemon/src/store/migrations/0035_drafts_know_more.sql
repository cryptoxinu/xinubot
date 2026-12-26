-- What a draft must know to be resolved again, and to teach something when the owner corrects it: its people with their
-- audiences, the thread that it answers, and what its flags say. And the step that made it, so that a step which runs
-- again after a crash finds its draft in the place of a second one.
ALTER TABLE drafts ADD COLUMN step_id TEXT;
ALTER TABLE drafts ADD COLUMN context TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(context));
-- Whom a text was for that the owner corrected. A draft can go to somebody else later, and what was said in it does not.
ALTER TABLE style_events ADD COLUMN recipients TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(recipients));
CREATE UNIQUE INDEX drafts_by_step ON drafts (step_id) WHERE step_id IS NOT NULL;
CREATE INDEX drafts_by_account ON drafts (account_id, created_at);
CREATE INDEX drafts_by_age ON drafts (edited_at) WHERE state IN ('open', 'prepared');
CREATE INDEX style_events_by_draft ON style_events (draft_id);
CREATE INDEX style_events_by_voice ON style_events (voice, created_at);

-- A purge blanks the text of a draft by its marker. What stands beside it goes in the same moment, whoever does it, and
-- a draft without a text can only end (R-130).
CREATE TRIGGER drafts_blanked AFTER UPDATE OF text_blob ON drafts WHEN NEW.text_blob GLOB 'purged:*'
BEGIN
  UPDATE drafts SET context = '{}',
    state = CASE WHEN state IN ('open', 'prepared', 'handed_off') THEN 'discarded' ELSE state END
  WHERE id = NEW.id;
END;
