-- Only a known text-only post can be recovered from its words. Earlier presses remain unknown.
ALTER TABLE x_holds ADD COLUMN browser_content TEXT
  CHECK (browser_content IN ('text', 'link', 'media', 'media_link'));
