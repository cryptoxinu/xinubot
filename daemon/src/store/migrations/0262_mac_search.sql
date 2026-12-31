-- A device's last invitation to choose folders. -1 means the owner declined future invitations.
ALTER TABLE devices ADD COLUMN file_offer_at INTEGER;
