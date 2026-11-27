CREATE TABLE `attempts` (
	`id` text PRIMARY KEY,
	`delivery_id` text NOT NULL,
	`number` integer NOT NULL,
	`started_at` integer NOT NULL,
	`duration_millis` integer NOT NULL,
	`outcome` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `deliveries` (
	`id` text PRIMARY KEY,
	`environment_id` text NOT NULL,
	`request_id` text NOT NULL,
	`destination` text NOT NULL,
	`url` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`completed_at` integer,
	`response_status` integer
);
--> statement-breakpoint
CREATE TABLE `routing` (
	`id` integer PRIMARY KEY,
	`version` integer NOT NULL,
	`applied_at` integer NOT NULL,
	`definition` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `attempts_delivery_id` ON `attempts` (`delivery_id`);--> statement-breakpoint
CREATE INDEX `deliveries_request_id` ON `deliveries` (`request_id`);