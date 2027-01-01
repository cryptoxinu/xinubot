-- Whether Xinu Bot goes on with another plan of the same company by itself when one has reached its limit (R-148).
-- `manual` until the owner chooses the other one.
ALTER TABLE model_bounds ADD COLUMN switching TEXT NOT NULL DEFAULT 'manual' CHECK (switching IN ('manual', 'automatic'));

-- The plan that the owner has put first at a company, by its program: { "<program>": { "account", "at" } }.
ALTER TABLE model_bounds ADD COLUMN first_plans TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(first_plans));
