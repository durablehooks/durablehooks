CREATE TABLE `arrivals` (
	`event_id` text NOT NULL,
	`receiver` text NOT NULL,
	`delivery_id` text NOT NULL,
	`attempt` integer NOT NULL,
	`request_id` text,
	`arrived_at` integer NOT NULL,
	`body_hash` text NOT NULL,
	`signature_ok` integer NOT NULL,
	`missing_headers` text NOT NULL,
	`hop_arrived` integer NOT NULL,
	`answered_status` integer NOT NULL,
	`answered_delay_seconds` integer NOT NULL,
	`repeats` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `arrivals_pk` PRIMARY KEY(`event_id`, `receiver`, `delivery_id`, `attempt`)
);
--> statement-breakpoint
CREATE TABLE `events` (
	`id` text PRIMARY KEY,
	`scenario` text NOT NULL,
	`sent_at` integer NOT NULL,
	`deadline` integer NOT NULL,
	`plan` text NOT NULL,
	`ingest_status` integer,
	`ingest_error` text,
	`ingest_answer` text,
	`request_id` text,
	`delivery_ids` text,
	`replayed_at` integer,
	`replay_claimed_at` integer,
	`replay_error` text,
	`said` text,
	`verdict` text NOT NULL,
	`finding` text,
	`steps` text,
	`checked_at` integer,
	`next_check_at` integer NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`first_attempt_millis` integer,
	`repeats` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `heartbeat` (
	`name` text PRIMARY KEY,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `events_due` ON `events` (`verdict`,`next_check_at`);--> statement-breakpoint
CREATE INDEX `events_window` ON `events` (`sent_at`,`scenario`,`verdict`,`repeats`,`first_attempt_millis`);--> statement-breakpoint
CREATE INDEX `events_scenario` ON `events` (`scenario`,`id`);--> statement-breakpoint
CREATE INDEX `events_verdict` ON `events` (`verdict`,`id`);