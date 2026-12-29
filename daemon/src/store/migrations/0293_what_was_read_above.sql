-- L03, L14 (CHANGES 2176). Up to which event the run above had read when it began this one. What the owner had said and nobody
-- had read by then is no part of the work that was passed on. Empty for one with no run above it, and for those from before.
ALTER TABLE runs ADD COLUMN above_read_to INTEGER;
