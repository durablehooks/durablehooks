CREATE TABLE `reach` (
	`part` text PRIMARY KEY,
	`down` integer NOT NULL,
	`failing` integer NOT NULL,
	`since` integer,
	`detail` text,
	`revision` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `troubles` (
	`scenario` text PRIMARY KEY,
	`wrong` integer NOT NULL,
	`since` integer,
	`last_wrong_at` integer,
	`wrongs` integer NOT NULL,
	`findings` text NOT NULL,
	`revision` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `events` ADD `wrong_told_at` integer;--> statement-breakpoint
CREATE INDEX `events_untold` ON `events` (`id`) WHERE verdict = 'wrong' and wrong_told_at is null;--> statement-breakpoint
-- Written by hand: an event that came out wrong before Acme told Slack is
-- marked told, so the first tick after this does not tell 90 days of them.
UPDATE `events` SET `wrong_told_at` = coalesce(`checked_at`, `sent_at`) WHERE `verdict` = 'wrong';
