ALTER TABLE `attempts` ADD `sent_headers` text;--> statement-breakpoint
ALTER TABLE `attempts` ADD `response_headers` text;--> statement-breakpoint
ALTER TABLE `deliveries` ADD `handed_out_headers` text;