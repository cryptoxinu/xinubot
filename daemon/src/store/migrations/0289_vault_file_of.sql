-- Whose sealed file some bytes are (R-728). It is asked at each look at a file, and few versions have one.
CREATE INDEX vault_versions_by_blob ON vault_versions (blob) WHERE blob IS NOT NULL;
