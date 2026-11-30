CREATE TABLE `usage_flush` (
	`id` integer PRIMARY KEY,
	`last_sent_at` integer,
	`unconfirmed_sends` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `usage_hours` (
	`hour` integer PRIMARY KEY,
	`requests` integer DEFAULT 0 NOT NULL,
	`request_bytes` integer DEFAULT 0 NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`relay_attempts` integer DEFAULT 0 NOT NULL,
	`delivered` integer DEFAULT 0 NOT NULL,
	`failed` integer DEFAULT 0 NOT NULL,
	`version` integer NOT NULL,
	`sent_version` integer DEFAULT 0 NOT NULL,
	`settled_version` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `usage_hours_unsettled` ON `usage_hours` (`hour`) WHERE version > settled_version;--> statement-breakpoint
CREATE INDEX `usage_hours_unsent` ON `usage_hours` (`hour`) WHERE version > sent_version;--> statement-breakpoint
-- What follows fills the meter from the chart's slots an environment
-- already has, so its history is reported on the first day. `requests`,
-- `delivered` and `failed` are exact; every attempt is counted as the
-- dispatcher's (delivered + failed + retried), since the slots do not say
-- who sent it, and no body's size was counted. Each hour is one count
-- (version 1), never sent and never settled, so it is reported like any
-- other.
INSERT INTO `usage_hours` (`hour`, `requests`, `request_bytes`, `attempts`, `relay_attempts`, `delivered`, `failed`, `version`, `sent_version`, `settled_version`)
	SELECT `hour`, sum(`requests`), 0, sum(`attempts`), 0, sum(`delivered`), sum(`failed`), 1, 0, 0
	FROM (
		SELECT `slot` - `slot` % 3600000 AS `hour`, `received` AS `requests`, 0 AS `attempts`, 0 AS `delivered`, 0 AS `failed`
		FROM `request_stats`
		UNION ALL
		SELECT `slot` - `slot` % 3600000, 0, `delivered` + `failed` + `retried`, `delivered`, `failed`
		FROM `delivery_stats`
	)
	GROUP BY `hour`;
