CREATE TABLE `alert_destinations` (
	`destination` text PRIMARY KEY,
	`opened_alert_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `alert_issues` (
	`issue_id` text PRIMARY KEY,
	`destination` text NOT NULL,
	`standing` text NOT NULL,
	`held_until` integer,
	`issue` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `alert_settings` (
	`id` integer PRIMARY KEY,
	`mail` integer DEFAULT 0 NOT NULL,
	`webhook_ciphertext` blob,
	`webhook_nonce` blob,
	`webhook_key_version` integer,
	`webhook_host` text,
	`webhook_last_four` text,
	`webhook_set_at` integer,
	`webhook_set_by` text
);
