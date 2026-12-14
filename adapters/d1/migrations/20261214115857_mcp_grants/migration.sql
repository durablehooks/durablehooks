CREATE TABLE `mcp_clients` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`redirects` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `mcp_grants` (
	`id` text PRIMARY KEY,
	`client_id` text NOT NULL,
	`client_name` text NOT NULL,
	`user_id` text NOT NULL,
	`session_id` text NOT NULL,
	`environment_id` text NOT NULL,
	`scopes` text NOT NULL,
	`resource` text NOT NULL,
	`redirect` text NOT NULL,
	`challenge` text NOT NULL,
	`expires_at` integer NOT NULL,
	`code` text,
	`code_expires_at` integer NOT NULL,
	`access` text,
	`access_expires_at` integer,
	`family` text,
	`refresh` text,
	CONSTRAINT `fk_mcp_grants_environment_id_environments_id_fk` FOREIGN KEY (`environment_id`) REFERENCES `environments`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `mcp_operations` (
	`id` text PRIMARY KEY,
	`grant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`environment_id` text NOT NULL,
	`client_name` text NOT NULL,
	`tool` text NOT NULL,
	`state` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`sealed` text,
	`result` text,
	CONSTRAINT `fk_mcp_operations_environment_id_environments_id_fk` FOREIGN KEY (`environment_id`) REFERENCES `environments`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `mcp_clients_expiry` ON `mcp_clients` (`expires_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_grants_code` ON `mcp_grants` (`code`);--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_grants_access` ON `mcp_grants` (`access`);--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_grants_family` ON `mcp_grants` (`family`);--> statement-breakpoint
CREATE INDEX `mcp_grants_owner` ON `mcp_grants` (`user_id`);--> statement-breakpoint
CREATE INDEX `mcp_grants_environment` ON `mcp_grants` (`environment_id`);--> statement-breakpoint
CREATE INDEX `mcp_grants_expiry` ON `mcp_grants` (`expires_at`);--> statement-breakpoint
CREATE INDEX `mcp_operations_activity` ON `mcp_operations` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `mcp_operations_environment` ON `mcp_operations` (`environment_id`);--> statement-breakpoint
CREATE INDEX `mcp_operations_expiry` ON `mcp_operations` (`expires_at`);