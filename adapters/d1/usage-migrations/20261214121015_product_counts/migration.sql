CREATE TABLE `product_activations` (
	`workspace_id` text PRIMARY KEY,
	`hour` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `product_counts` (
	`id` text PRIMARY KEY,
	`hour` integer NOT NULL,
	`label` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `product_exports` (
	`hour` integer PRIMARY KEY,
	`events` text NOT NULL,
	`sent` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `product_activations_hour` ON `product_activations` (`hour`);--> statement-breakpoint
CREATE INDEX `product_counts_hour` ON `product_counts` (`hour`);