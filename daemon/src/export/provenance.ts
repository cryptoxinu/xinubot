/** The space whose export takes what belongs to no single one. */
export const HOME_SPACE = 'personal';

/**
 * An import has no thread. Its proposal records the one space of the import even when an edit on acceptance
 * clears the fact's own labels. Keep an unknown home distinct for the counts outside Personal (R-533).
 */
export const FACTS_WITH_HOME = `
  SELECT f.*, coalesce(f.space, t.space,
    CASE WHEN p.kind = 'fact' AND p.origin = 'imported' AND json_array_length(p.source, '$.labels.spaces') = 1
      THEN json_extract(p.source, '$.labels.spaces[0]') END) AS home
  FROM facts f LEFT JOIN messages m ON m.id = f.source_msg LEFT JOIN proposals p ON p.id = f.source_msg
  LEFT JOIN threads t ON t.id = ifnull(m.thread_id, json_extract(p.source, '$.threadId'))`;
