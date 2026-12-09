CREATE TABLE `app_passes` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`label` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	`key_fingerprint` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `app_passes_token_hash_unique` ON `app_passes` (`token_hash`);--> statement-breakpoint
CREATE INDEX `app_passes_label` ON `app_passes` (`owner_id`,`label`,`revoked_at`);