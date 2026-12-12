CREATE TABLE `billing_exports` (
	`id` text PRIMARY KEY,
	`workspace_id` text NOT NULL,
	`start` integer NOT NULL,
	`plan` text NOT NULL,
	`quantity` integer NOT NULL,
	`sent` integer
);
--> statement-breakpoint
CREATE TABLE `billing_mail` (
	`id` text PRIMARY KEY,
	`claimed` integer NOT NULL,
	`sent` integer
);
--> statement-breakpoint
CREATE TABLE `billing_periods` (
	`subscription_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`start` integer NOT NULL,
	`end` integer NOT NULL,
	`plan` text NOT NULL,
	`allowance` integer NOT NULL,
	`closed` integer,
	`checked` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `billing_periods_pk` PRIMARY KEY(`workspace_id`, `start`)
);
--> statement-breakpoint
CREATE INDEX `billing_exports_period` ON `billing_exports` (`workspace_id`,`start`);--> statement-breakpoint
CREATE INDEX `billing_periods_due` ON `billing_periods` (`checked`);