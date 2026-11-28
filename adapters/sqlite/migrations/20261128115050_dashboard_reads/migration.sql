CREATE TABLE `delivery_stats` (
	`slot` integer NOT NULL,
	`source` text NOT NULL,
	`destination` text NOT NULL,
	`delivered` integer DEFAULT 0 NOT NULL,
	`failed` integer DEFAULT 0 NOT NULL,
	`d00` integer DEFAULT 0 NOT NULL,
	`d01` integer DEFAULT 0 NOT NULL,
	`d02` integer DEFAULT 0 NOT NULL,
	`d03` integer DEFAULT 0 NOT NULL,
	`d04` integer DEFAULT 0 NOT NULL,
	`d05` integer DEFAULT 0 NOT NULL,
	`d06` integer DEFAULT 0 NOT NULL,
	`d07` integer DEFAULT 0 NOT NULL,
	`d08` integer DEFAULT 0 NOT NULL,
	`d09` integer DEFAULT 0 NOT NULL,
	`d10` integer DEFAULT 0 NOT NULL,
	`d11` integer DEFAULT 0 NOT NULL,
	`d12` integer DEFAULT 0 NOT NULL,
	`d13` integer DEFAULT 0 NOT NULL,
	`d14` integer DEFAULT 0 NOT NULL,
	`d15` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `delivery_stats_pk` PRIMARY KEY(`slot`, `source`, `destination`)
);
--> statement-breakpoint
CREATE TABLE `request_stats` (
	`slot` integer NOT NULL,
	`source` text NOT NULL,
	`received` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `request_stats_pk` PRIMARY KEY(`slot`, `source`)
);
--> statement-breakpoint
ALTER TABLE `deliveries` ADD `source` text;--> statement-breakpoint
ALTER TABLE `deliveries` ADD `attempt_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `deliveries` ADD `last_outcome` text;--> statement-breakpoint
ALTER TABLE `deliveries` ADD `last_duration_millis` integer;--> statement-breakpoint
ALTER TABLE `requests` ADD `source` text;--> statement-breakpoint
ALTER TABLE `requests` ADD `delivery_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `deliveries_status_id` ON `deliveries` (`status`,`id`);--> statement-breakpoint
CREATE INDEX `deliveries_destination_id` ON `deliveries` (`destination`,`id`);--> statement-breakpoint
CREATE INDEX `deliveries_status_request_id` ON `deliveries` (`status`,`request_id`);--> statement-breakpoint
CREATE INDEX `requests_source_id` ON `requests` (`source`,`id`);--> statement-breakpoint
CREATE INDEX `requests_unrouted` ON `requests` (`id`) WHERE delivery_count = 0;--> statement-breakpoint
-- What follows fills the new columns and counts for rows stored before
-- them, so an environment that already has data lists and counts it right.
UPDATE `requests` SET `delivery_count` = (SELECT count(*) FROM `deliveries` WHERE `deliveries`.`request_id` = `requests`.`id`);--> statement-breakpoint
UPDATE `deliveries` SET
	`attempt_count` = (SELECT count(*) FROM `attempts` WHERE `attempts`.`delivery_id` = `deliveries`.`id`),
	`last_duration_millis` = (SELECT `duration_millis` FROM `attempts` WHERE `attempts`.`delivery_id` = `deliveries`.`id` ORDER BY `number` DESC LIMIT 1),
	`last_outcome` = (SELECT json_extract(`outcome`, '$._tag') FROM `attempts` WHERE `attempts`.`delivery_id` = `deliveries`.`id` ORDER BY `number` DESC LIMIT 1);--> statement-breakpoint
INSERT INTO `request_stats` (`slot`, `source`, `received`)
	SELECT (`received_at` / 300000) * 300000, '', count(*) FROM `requests` GROUP BY 1;--> statement-breakpoint
INSERT INTO `delivery_stats` (`slot`, `source`, `destination`, `delivered`, `failed`)
	SELECT (`completed_at` / 300000) * 300000, '', `destination`,
		sum(CASE WHEN `status` = 'delivered' THEN 1 ELSE 0 END),
		sum(CASE WHEN `status` = 'failed' THEN 1 ELSE 0 END)
	FROM `deliveries` WHERE `completed_at` IS NOT NULL GROUP BY 1, 3;
