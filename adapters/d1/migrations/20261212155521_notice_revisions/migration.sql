ALTER TABLE `notice_channels` ADD `revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `notice_channels_revision` ON `notice_channels` (`revision`);