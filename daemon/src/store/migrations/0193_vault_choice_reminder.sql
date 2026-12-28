-- When no thread can hold the notice, the vault list itself explains why the item asks.
ALTER TABLE vault_items ADD COLUMN choice_reminder TEXT
  CHECK (choice_reminder IN ('vault_were_always', 'vault_new_value'));
