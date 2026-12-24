-- The link key of a device (R-352): 64 hexadecimal digits. Empty for a device that was paired without the link.
ALTER TABLE devices ADD COLUMN link_pub TEXT CHECK (length(link_pub) = 64 AND link_pub NOT GLOB '*[^0-9a-f]*');
-- One key opens the way for one device, so taking a device off the list takes its key off.
CREATE UNIQUE INDEX devices_by_link_key ON devices (link_pub) WHERE state = 'enrolled';
