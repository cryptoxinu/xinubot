-- What a bot has paid with a card of the owner's, or began to (L83). It holds no number of a card. A line is written before
-- anything is typed, so nothing is paid twice, and it stays when the card leaves the vault.
CREATE TABLE purchases (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'act_*'),
  -- A digest of the work, the shop and the cart: the same purchase in the same work is one.
  intent TEXT NOT NULL,
  -- A digest of the shop and the cart alone: the same purchase in another work is told to the owner.
  cart_key TEXT NOT NULL,
  item_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  run_id TEXT NOT NULL,
  root_id TEXT NOT NULL,
  shop TEXT NOT NULL,
  cart TEXT NOT NULL CHECK (json_valid(cart)),
  total INTEGER NOT NULL CHECK (total > 0),
  currency TEXT NOT NULL,
  -- `sent` is written before the button is pressed: from there on nobody presses it again by themselves.
  state TEXT NOT NULL CHECK (state IN ('reserved', 'filled', 'sent', 'paid', 'failed', 'unknown', 'released')),
  service_ref TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX purchases_once ON purchases (intent) WHERE state NOT IN ('failed', 'released');
CREATE INDEX purchases_by_cart ON purchases (cart_key, created_at);
CREATE INDEX purchases_by_item ON purchases (item_id, created_at);
