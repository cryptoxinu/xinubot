/** The space whose export takes what belongs to no single one. */
export const HOME_SPACE = 'personal';

/** Keep an unknown home distinct so exports outside Personal can count what they had to omit (R-533). */
export const FACTS_WITH_HOME = `
  SELECT f.*, coalesce(f.space, t.space) AS home
  FROM facts f LEFT JOIN messages m ON m.id = f.source_msg LEFT JOIN proposals p ON p.id = f.source_msg
  LEFT JOIN threads t ON t.id = ifnull(m.thread_id, json_extract(p.source, '$.threadId'))`;
