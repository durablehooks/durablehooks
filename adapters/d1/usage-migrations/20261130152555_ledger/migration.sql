CREATE TABLE `usage_daily` (
	`environment_id` text NOT NULL,
	`day` integer NOT NULL,
	`meter` text NOT NULL,
	`quantity` integer NOT NULL,
	CONSTRAINT `usage_daily_pk` PRIMARY KEY(`environment_id`, `day`, `meter`)
);
--> statement-breakpoint
CREATE TABLE `usage_dead_letters` (
	`id` text PRIMARY KEY,
	`at` integer NOT NULL,
	`environment_id` text,
	`reason` text NOT NULL,
	`message` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `usage_environments` (
	`environment_id` text PRIMARY KEY,
	`workspace_id` text,
	`first_report_at` integer,
	`last_report_at` integer,
	`storage_bytes` integer,
	`storage_read_at` integer,
	`final_report_at` integer
);
--> statement-breakpoint
CREATE TABLE `usage_hourly` (
	`environment_id` text NOT NULL,
	`hour` integer NOT NULL,
	`meter` text NOT NULL,
	`quantity` integer NOT NULL,
	`version` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `usage_hourly_pk` PRIMARY KEY(`environment_id`, `hour`, `meter`)
);
--> statement-breakpoint
CREATE TABLE `usage_storage_daily` (
	`environment_id` text NOT NULL,
	`day` integer NOT NULL,
	`storage_bytes` integer NOT NULL,
	CONSTRAINT `usage_storage_daily_pk` PRIMARY KEY(`environment_id`, `day`)
);
--> statement-breakpoint
CREATE INDEX `usage_daily_day` ON `usage_daily` (`day`);--> statement-breakpoint
CREATE INDEX `usage_daily_meter_day` ON `usage_daily` (`meter`,`day`);--> statement-breakpoint
CREATE INDEX `usage_dead_letters_at` ON `usage_dead_letters` (`at`,`id`);--> statement-breakpoint
CREATE INDEX `usage_environments_workspace_id` ON `usage_environments` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `usage_environments_storage_bytes` ON `usage_environments` (`storage_bytes`,`environment_id`);--> statement-breakpoint
CREATE INDEX `usage_hourly_hour` ON `usage_hourly` (`hour`);--> statement-breakpoint
CREATE INDEX `usage_hourly_meter_hour` ON `usage_hourly` (`meter`,`hour`);