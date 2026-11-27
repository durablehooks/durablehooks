CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY,
	`environment_id` text NOT NULL,
	`name` text NOT NULL,
	`hint` text NOT NULL,
	`secret_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE TABLE `environments` (
	`id` text PRIMARY KEY,
	`workspace_id` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_secret_hash` ON `api_keys` (`secret_hash`);--> statement-breakpoint
CREATE INDEX `api_keys_environment_id` ON `api_keys` (`environment_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `environments_slug` ON `environments` (`slug`);--> statement-breakpoint
CREATE INDEX `environments_workspace_id` ON `environments` (`workspace_id`);