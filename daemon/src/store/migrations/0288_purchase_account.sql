-- The connection with which a bot was signed in at the shop (R-727). Only with it can the shop's own page of orders be looked
-- at when no answer came. Null for a purchase without one, and for every purchase before this.
ALTER TABLE purchases ADD COLUMN account_id TEXT;
