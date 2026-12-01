CREATE TABLE `observations` (
	`seq` integer PRIMARY KEY AUTOINCREMENT,
	`at` integer NOT NULL,
	`part` text NOT NULL,
	`up` integer NOT NULL,
	`detail` text
);
