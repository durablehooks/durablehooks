CREATE TABLE `destination_attempts` (
	`destination` text PRIMARY KEY,
	`attempt_id` text NOT NULL,
	`started_at` integer NOT NULL
);
