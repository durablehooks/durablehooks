-- Legacy readers only look for 'slack'. Hide that key from them and
-- prevent an old admin from recreating it, even on a fresh installation.
CREATE TRIGGER notice_channels_reject_legacy
BEFORE INSERT ON notice_channels WHEN NEW.key = 'slack'
BEGIN
  SELECT RAISE(ABORT, 'Slack routing requires the revision-aware admin');
END;--> statement-breakpoint
UPDATE notice_channels SET key = 'slack:' || revision WHERE key = 'slack';
