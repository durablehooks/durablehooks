ALTER TABLE `environments` ADD `local_to` text;--> statement-breakpoint
CREATE UNIQUE INDEX `environments_local_to` ON `environments` (`workspace_id`,`local_to`);