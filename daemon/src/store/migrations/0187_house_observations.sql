-- R-484: a value discovered on reconnect says nothing about the hour someone turned the switch.
-- Older observations have no such evidence. Keep their history without treating them as timed acts.
ALTER TABLE house_log ADD COLUMN after_silence INTEGER CHECK (after_silence IN (0, 1));
