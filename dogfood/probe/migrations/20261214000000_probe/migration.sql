-- One row per OAuth enrollment. NULL ciphertext is only valid before the
-- first exchange. A claim survives an ambiguous exchange to prevent reuse.
CREATE TABLE credentials (
  enrollment TEXT PRIMARY KEY,
  ciphertext TEXT,
  claim TEXT,
  busy_until INTEGER NOT NULL
);
--> statement-breakpoint
-- Only currently expected synthetic events can produce receipts.
CREATE TABLE receipts (
  event TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  request TEXT,
  delivery TEXT
);
