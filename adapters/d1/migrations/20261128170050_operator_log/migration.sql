CREATE TABLE `operator_log` (
	`id` text PRIMARY KEY,
	`at` integer NOT NULL,
	`operator_user_id` text,
	`operator_email` text NOT NULL,
	`action` text NOT NULL,
	`target_kind` text,
	`target_id` text,
	`reason` text,
	`outcome` text NOT NULL,
	`ended_at` integer
);
