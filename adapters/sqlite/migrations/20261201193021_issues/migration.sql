CREATE TABLE `issue_deliveries` (
	`issue_id` text NOT NULL,
	`delivery_id` text NOT NULL,
	CONSTRAINT `issue_deliveries_pk` PRIMARY KEY(`issue_id`, `delivery_id`)
);
--> statement-breakpoint
CREATE TABLE `issues` (
	`id` text PRIMARY KEY,
	`environment_id` text NOT NULL,
	`destination` text NOT NULL,
	`kind` text NOT NULL,
	`state` text NOT NULL,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`attempts_failed` integer NOT NULL,
	`deliveries_affected` integer NOT NULL,
	`last` text NOT NULL,
	`acknowledged` text,
	`resolved` text
);
--> statement-breakpoint
CREATE INDEX `issues_live_destination` ON `issues` (`destination`) WHERE state <> 'resolved';--> statement-breakpoint
CREATE INDEX `issues_live_id` ON `issues` (`id`) WHERE state <> 'resolved';--> statement-breakpoint
CREATE INDEX `issues_state_id` ON `issues` (`state`,`id`);