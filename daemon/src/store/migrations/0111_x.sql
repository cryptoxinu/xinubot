-- The owner's own account at X (L44). A post there is a draft like a mail, so `drafts` takes one more channel. A check goes
-- only with a table made anew: this one has every column, check, index and trigger that it had, and every channel, and no
-- table points at it. A later migration that makes it anew carries them too. `accounts.kind` has no check since 0044.
CREATE TABLE drafts_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'drf_*' AND length(id) = 30),
  card_id TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT NOT NULL,
  intent_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('mail', 'slack', 'text', 'x')),
  account_id TEXT NOT NULL,
  target TEXT NOT NULL CHECK (json_valid(target)),
  text_blob TEXT NOT NULL,
  with_signature INTEGER NOT NULL CHECK (with_signature IN (0, 1)),
  language TEXT NOT NULL,
  newest_message_id TEXT,
  claims TEXT NOT NULL CHECK (json_valid(claims)),
  voice TEXT NOT NULL,
  voice_version INTEGER NOT NULL,
  voice_reason TEXT NOT NULL,
  thread_audience TEXT,
  exemplar_ids TEXT NOT NULL CHECK (json_valid(exemplar_ids)),
  model TEXT NOT NULL,
  model_revision TEXT NOT NULL,
  lint_version INTEGER NOT NULL,
  lint TEXT NOT NULL CHECK (json_valid(lint)),
  state TEXT NOT NULL CHECK (state IN ('open', 'prepared', 'handed_off', 'sending', 'sent', 'discarded', 'expired')),
  handoff_id TEXT,
  action_id TEXT,
  edited_at INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  step_id TEXT,
  context TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(context))
) STRICT;
INSERT INTO drafts_next (id, card_id, thread_id, run_id, intent_id, bot, space, channel, account_id, target, text_blob,
  with_signature, language, newest_message_id, claims, voice, voice_version, voice_reason, thread_audience,
  exemplar_ids, model, model_revision, lint_version, lint, state, handoff_id, action_id, edited_at, rev,
  created_at, step_id, context)
SELECT id, card_id, thread_id, run_id, intent_id, bot, space, channel, account_id, target, text_blob,
  with_signature, language, newest_message_id, claims, voice, voice_version, voice_reason, thread_audience,
  exemplar_ids, model, model_revision, lint_version, lint, state, handoff_id, action_id, edited_at, rev,
  created_at, step_id, context
FROM drafts ORDER BY rowid;
DROP TABLE drafts;
ALTER TABLE drafts_next RENAME TO drafts;
CREATE INDEX drafts_by_card ON drafts (card_id);
CREATE INDEX drafts_by_text ON drafts (text_blob);
CREATE UNIQUE INDEX drafts_by_step ON drafts (step_id) WHERE step_id IS NOT NULL;
CREATE INDEX drafts_by_account ON drafts (account_id, created_at);
CREATE INDEX drafts_by_age ON drafts (edited_at) WHERE state IN ('open', 'prepared');
CREATE TRIGGER drafts_blanked AFTER UPDATE OF text_blob ON drafts WHEN NEW.text_blob GLOB 'purged:*'
BEGIN
  UPDATE drafts SET context = '{}',
    state = CASE WHEN state IN ('open', 'prepared', 'handed_off') THEN 'discarded' ELSE state END
  WHERE id = NEW.id;
END;

-- What the owner's corrections teach has the same check, and nothing points at it either.
CREATE TABLE style_events_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'sty_*' AND length(id) = 30),
  draft_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('mail', 'slack', 'text', 'x')),
  kind TEXT NOT NULL CHECK (kind IN ('accepted', 'edited', 'rewritten', 'discarded')),
  voice TEXT NOT NULL,
  voice_version INTEGER NOT NULL,
  exemplar_ids TEXT NOT NULL CHECK (json_valid(exemplar_ids)),
  model TEXT NOT NULL,
  model_revision TEXT NOT NULL,
  draft_blob TEXT NOT NULL,
  final_blob TEXT,
  diff TEXT,
  changed_share REAL,
  recipient_audience TEXT NOT NULL,
  lint TEXT NOT NULL CHECK (json_valid(lint)),
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  created_at INTEGER NOT NULL,
  recipients TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(recipients))
) STRICT;
INSERT INTO style_events_next (id, draft_id, run_id, bot, space, channel, kind, voice, voice_version, exemplar_ids, model,
  model_revision, draft_blob, final_blob, diff, changed_share, recipient_audience, lint, origin, labels, created_at,
  recipients)
SELECT id, draft_id, run_id, bot, space, channel, kind, voice, voice_version, exemplar_ids, model,
  model_revision, draft_blob, final_blob, diff, changed_share, recipient_audience, lint, origin, labels, created_at,
  recipients
FROM style_events ORDER BY rowid;
DROP TABLE style_events;
ALTER TABLE style_events_next RENAME TO style_events;
CREATE INDEX style_events_by_draft ON style_events (draft_id);
CREATE INDEX style_events_by_voice ON style_events (voice, created_at);

-- One row for each post that may go out on X, whichever way it goes. The transaction that writes it looks first whether one
-- like it has not ended, and it is written before the request, the press or the address goes out. `claimed`: on its way.
-- `unresolved`: nobody knows whether it is there, and only the owner says it. No word of a post is in it, so a purge
-- leaves it, and every backup has it.
CREATE TABLE x_holds (
  id TEXT PRIMARY KEY NOT NULL,
  -- The connected account; null for a browser that may be signed in as anybody.
  account_id TEXT,
  "from" TEXT NOT NULL CHECK ("from" IN ('action', 'handoff', 'browser')),
  -- The id of that action or hand-off; for the browser that of its press.
  ref TEXT NOT NULL,
  intent_id TEXT NOT NULL,
  text_digest TEXT NOT NULL,
  -- The post that it answers, and the one that it corrects.
  answers TEXT,
  edits TEXT,
  state TEXT NOT NULL CHECK (state IN ('claimed', 'unresolved', 'ended')),
  opened_at INTEGER NOT NULL,
  -- `posted` and `refused`: X has clearly said so. The other two are the word of the owner.
  ended TEXT CHECK (ended IN ('posted', 'refused', 'there', 'not_there')),
  ended_at INTEGER,
  -- What X has called it, when X has said so.
  post_id TEXT,
  taken_back_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE ("from", ref),
  CHECK ((state = 'ended') = (ended IS NOT NULL)),
  CHECK ((ended IS NULL) = (ended_at IS NULL)),
  CHECK (post_id IS NULL OR ended IN ('posted', 'there'))
) STRICT;
CREATE INDEX x_holds_open ON x_holds (opened_at) WHERE state <> 'ended';
CREATE INDEX x_holds_by_text ON x_holds (text_digest);
CREATE INDEX x_holds_by_post ON x_holds (post_id) WHERE post_id IS NOT NULL;
CREATE TRIGGER x_holds_end_once BEFORE UPDATE OF state, ended ON x_holds WHEN OLD.state = 'ended'
BEGIN SELECT RAISE (ABORT, 'what became of a post is said once'); END;

-- The sends of one draft that goes out as several, in their order. One yes of the owner names all of them, and each is used
-- up by itself.
CREATE TABLE send_series (
  series_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  action_id TEXT NOT NULL UNIQUE,
  draft_id TEXT NOT NULL,
  approval_id TEXT,
  used_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (series_id, n)
) STRICT;
-- After a restore, and after an update that was taken back, the data can be older than the newest post. Nothing goes out on
-- X until the owner has said once, in the epoch that then began, that the newest posts are right. `who`: an account, or
-- `browser` where none is connected.
CREATE TABLE x_looks (
  who TEXT PRIMARY KEY NOT NULL,
  epoch INTEGER NOT NULL,
  device_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;
