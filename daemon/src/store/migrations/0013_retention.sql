-- What is left of the usage of a month once the detail of its runs has gone (R-274). An empty text stands for "none", so
-- that each kind of request has one row.
CREATE TABLE usage_months (
  -- As the owner's clock had it when the detail went: `2027-01`.
  month TEXT NOT NULL,
  -- The start of the month, or the last payment in advance to this provider since then: what is left of a payment counts
  -- from its own time on.
  from_at INTEGER NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  source TEXT NOT NULL,
  automation TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  profile TEXT NOT NULL,
  -- The one device that is given the thread (R-127).
  private_to TEXT NOT NULL,
  requests INTEGER NOT NULL,
  input INTEGER NOT NULL,
  cached_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  output INTEGER NOT NULL,
  cost_micro INTEGER NOT NULL,
  -- How many of the requests had an estimated cost, and how many were taken for free with what they would have cost.
  estimated INTEGER NOT NULL,
  assumed_free INTEGER NOT NULL,
  assumed_free_micro INTEGER NOT NULL,
  -- The greatest of all requests, by which the next one is reserved: input tokens for each byte, the share by which the
  -- cost passed what was reserved, and the cost of one search.
  most_tokens_a_byte REAL,
  most_overrun REAL,
  dearest_search_micro INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (month, from_at, bot, space, source, automation, provider, model, profile, private_to)
) STRICT;
CREATE INDEX usage_months_by_provider ON usage_months (provider, from_at);

-- When the detail of a run went. Empty: there is some, or nobody has looked yet.
ALTER TABLE runs ADD COLUMN detail_gone_at INTEGER;
CREATE INDEX runs_with_detail ON runs (ended_at, id) WHERE ended_at IS NOT NULL AND detail_gone_at IS NULL;
CREATE INDEX reservations_by_run ON reservations (run_id);
CREATE INDEX audit_log_of_runs ON audit_log (n) WHERE salt <> '' AND kind IN (
  'decision', 'approval', 'dispatch', 'receipt', 'resolve', 'undo', 'send.reported', 'search');
