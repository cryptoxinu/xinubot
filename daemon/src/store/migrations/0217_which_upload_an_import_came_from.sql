-- The digest of the upload that an import was made from. `archive` names it only while the import may still read it. This
-- stays until the import itself is purged, so a purge finds the same bytes also when somebody has sent them once more.
ALTER TABLE imports ADD COLUMN came_from TEXT;
UPDATE imports SET came_from = archive WHERE archive IS NOT NULL;
CREATE INDEX imports_by_upload ON imports (came_from) WHERE came_from IS NOT NULL;
