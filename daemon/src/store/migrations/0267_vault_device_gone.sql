-- "Always" also ends when the device that signed it is removed or set up again, and that is a reason of its own.
ALTER TABLE vault_items ADD COLUMN reminder TEXT
  CHECK (reminder IN ('vault_were_always', 'vault_new_value', 'vault_device_gone'));
UPDATE vault_items SET reminder = choice_reminder WHERE choice_reminder IS NOT NULL;
ALTER TABLE vault_items DROP COLUMN choice_reminder;
ALTER TABLE vault_items RENAME COLUMN reminder TO choice_reminder;
