-- The views that stand on sources, so that a change in a source finds them without reading every view there is.
CREATE INDEX views_with_sources ON views (id) WHERE json_type(body, '$.sources') IS NOT NULL;
