CREATE TABLE `secrets` (
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`version` integer NOT NULL,
	`ciphertext` blob NOT NULL,
	`nonce` blob NOT NULL,
	`key_version` integer NOT NULL,
	`last_four` text NOT NULL,
	`set_at` integer NOT NULL,
	`set_by` text NOT NULL,
	`accepted_until` integer,
	CONSTRAINT `secrets_pk` PRIMARY KEY(`kind`, `name`, `version`)
);
