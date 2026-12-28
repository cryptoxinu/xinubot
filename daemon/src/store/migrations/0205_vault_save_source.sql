-- Repeats share an item and version. Find the save of this particular message or card.
CREATE INDEX events_vault_source ON events (
  coalesce(json_extract(payload, '$.messageId'), json_extract(payload, '$.cardId')),
  json_extract(payload, '$.chip.item'), json_extract(payload, '$.version')
) WHERE type = 'vault.saved';
