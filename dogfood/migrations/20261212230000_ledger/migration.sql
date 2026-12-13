-- One row per notification. A failed post releases its row. A successful
-- post keeps it, so a GitHub redelivery with a new delivery ID stays quiet.
-- Each reply remembers its root and, for CI, the attempt it reported.
CREATE TABLE notifications (
  key text PRIMARY KEY,
  claim text NOT NULL,
  lease_until integer,
  sent_at integer,
  thread_key text,
  thread_ts text,
  attempt integer,
  recovered integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
-- Both the lease check and the latest posted attempt look up a thread.
CREATE INDEX notifications_thread ON notifications (thread_key, attempt DESC);
