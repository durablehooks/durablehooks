-- What the GitHub to Slack worker remembers, in D1. Apply it once with
-- `wrangler d1 execute <database> --file schema.sql`.

-- One row a notification, keyed by its repository and the key events.js
-- gives it, so a replay or a redelivery of the same GitHub event posts
-- nothing new. A row with no `sent_at` is a claim held until `lease_until`
-- (milliseconds since the epoch): another instance waits for it, and takes
-- it over once it has expired. A failed post deletes its own claim.
CREATE TABLE IF NOT EXISTS notifications (
  key TEXT PRIMARY KEY,
  claim TEXT NOT NULL,
  lease_until INTEGER,
  sent_at INTEGER
);

-- The Slack message that opened a thread, such as a CI run's first failure,
-- keyed by repository, channel and the thread key events.js gives it, so
-- later messages about the same run reply under it. The first one posted
-- wins.
CREATE TABLE IF NOT EXISTS threads (
  key TEXT PRIMARY KEY,
  ts TEXT NOT NULL
);
