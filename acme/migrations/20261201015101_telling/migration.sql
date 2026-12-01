CREATE TABLE `leases` (
	`name` text PRIMARY KEY,
	`holder` text NOT NULL,
	`until` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `tellings` (
	`seq` integer PRIMARY KEY AUTOINCREMENT,
	`at` integer NOT NULL,
	`posts` text NOT NULL,
	`settled` integer DEFAULT 0 NOT NULL,
	`changes` text NOT NULL,
	`applied` integer DEFAULT false NOT NULL
);
