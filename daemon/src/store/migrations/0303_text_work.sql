-- R-734. Only Host can spend an order. Ended ids keep a scan of standing orders from offering them again.
CREATE TABLE text_orders (
  id TEXT PRIMARY KEY NOT NULL,
  work TEXT NOT NULL,
  own_id TEXT,
  revision INTEGER NOT NULL,
  account TEXT NOT NULL,
  space TEXT NOT NULL,
  device_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  body TEXT CHECK (body IS NULL OR json_valid(body)),
  key_id TEXT,
  signature TEXT,
  state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'ending', 'ended')),
  renewal INTEGER NOT NULL CHECK (renewal IN (0, 1)),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX text_orders_work ON text_orders(work);
CREATE INDEX text_orders_due ON text_orders(state, expires_at);

-- Capture which approved plan actually started each run. A later edit cannot adopt a run of an earlier version.
CREATE TABLE text_work_runs (
  run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs ON DELETE CASCADE,
  own_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER text_work_started AFTER INSERT ON runs WHEN NEW.source = 'automation' AND NEW.id = NEW.root_id AND NEW.occurrence_id IS NOT NULL BEGIN
  INSERT INTO text_work_runs SELECT NEW.id, a.own_id, a.approved_version, a.approved_digest, NEW.created_at
    FROM automations a JOIN occurrences o ON o.bot = a.bot AND o.automation = a.slug
    WHERE a.bot = NEW.bot AND a.slug = NEW.automation AND o.id = NEW.occurrence_id
    AND a.enabled = 1 AND a.approved_version = a.version AND a.approved_digest IS NOT NULL;
END;

CREATE TRIGGER text_work_changed AFTER UPDATE OF enabled, version, approved_digest, approved_version, own_id ON automations
WHEN NEW.enabled = 0 OR OLD.version <> NEW.version OR OLD.own_id <> NEW.own_id
  OR NEW.approved_digest IS NOT OLD.approved_digest OR NEW.approved_version IS NOT OLD.approved_version BEGIN
  UPDATE text_orders SET state = 'ending' WHERE own_id = OLD.own_id AND state IN ('pending', 'active');
END;
CREATE TRIGGER text_work_deleted AFTER DELETE ON automations BEGIN
  UPDATE text_orders SET state = 'ending' WHERE own_id = OLD.own_id AND state IN ('pending', 'active');
END;
CREATE TRIGGER text_work_taken_back AFTER UPDATE OF revoked_at, people, only_this ON standing_orders BEGIN
  UPDATE text_orders SET state = 'ending' WHERE own_id = OLD.own_id AND state IN ('pending', 'active');
END;
CREATE TRIGGER text_work_forgotten AFTER DELETE ON standing_orders BEGIN
  UPDATE text_orders SET state = 'ending', body = NULL, signature = NULL
    WHERE own_id = OLD.own_id AND state <> 'ended';
END;
CREATE TRIGGER text_work_device AFTER UPDATE OF state, let_in_by, vouched_at, disowned_at ON devices
WHEN NEW.state <> 'enrolled' OR NEW.is_owners <> 1 OR NEW.disowned_at IS NOT NULL BEGIN
  UPDATE text_orders SET state = 'ending' WHERE device_id = OLD.id AND state IN ('pending', 'active');
END;
CREATE TRIGGER text_work_account AFTER UPDATE OF binding, state ON accounts WHEN NEW.binding <> OLD.binding OR NEW.state = 'removing' BEGIN
  UPDATE text_orders SET state = 'ending' WHERE account = OLD.id AND state IN ('pending', 'active');
END;
CREATE TRIGGER text_work_account_gone AFTER DELETE ON accounts BEGIN
  UPDATE text_orders SET state = 'ending', body = NULL, signature = NULL WHERE account = OLD.id AND state <> 'ended';
END;
CREATE TRIGGER text_work_key AFTER UPDATE OF state ON approval_keys WHEN NEW.state <> 'active' BEGIN
  UPDATE text_orders SET state = 'ending' WHERE key_id = OLD.key_id AND state IN ('pending', 'active');
END;
CREATE TRIGGER text_work_brake AFTER INSERT ON meta WHEN NEW.key = 'paused_by.owner' BEGIN
  UPDATE text_orders SET state = 'ending' WHERE state IN ('pending', 'active');
END;
CREATE TRIGGER text_work_epoch AFTER UPDATE OF value ON meta WHEN NEW.key = 'epoch' AND NEW.value <> OLD.value BEGIN
  UPDATE text_orders SET state = 'ending' WHERE state IN ('pending', 'active');
END;
CREATE TRIGGER text_work_message AFTER DELETE ON messages BEGIN
  UPDATE text_orders SET state = 'ending', body = NULL, signature = NULL WHERE message_id = OLD.id AND state <> 'ended';
END;
CREATE TRIGGER text_work_reworded AFTER UPDATE OF blocks ON messages WHEN NEW.blocks <> OLD.blocks BEGIN
  UPDATE text_orders SET state = 'ending', body = NULL, signature = NULL WHERE message_id = OLD.id AND state <> 'ended';
END;
