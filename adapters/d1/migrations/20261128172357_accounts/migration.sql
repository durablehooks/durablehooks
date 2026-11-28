CREATE TABLE `disabled_accounts` (
	`user_id` text PRIMARY KEY,
	`disabled_at` integer NOT NULL,
	`disabled_by_user_id` text NOT NULL,
	`disabled_by_email` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sign_up_allowlist` (
	`email` text PRIMARY KEY,
	`added_at` integer NOT NULL,
	`added_by_user_id` text NOT NULL,
	`added_by_email` text NOT NULL
);
