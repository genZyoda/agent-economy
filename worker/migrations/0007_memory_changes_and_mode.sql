CREATE TABLE `mirror_memory_changes` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`at` text NOT NULL,
	`memory_id` text NOT NULL,
	`before` text,
	`after` text NOT NULL,
	`via` text NOT NULL,
	`source` text DEFAULT '' NOT NULL,
	`agent` text DEFAULT '' NOT NULL,
	`run_id` text,
	`reason` text DEFAULT '' NOT NULL,
	`undone_at` text,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_memory_changes_via" CHECK("mirror_memory_changes"."via" in ('applied', 'direct', 'approved', 'owner', 'undo'))
);
--> statement-breakpoint
CREATE INDEX `mirror_memory_changes_at` ON `mirror_memory_changes` (`owner_id`,`at`);--> statement-breakpoint
CREATE TABLE `mirror_refusals` (
	`owner_id` text NOT NULL,
	`key` text NOT NULL,
	`state` text NOT NULL,
	`at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `key`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_refusals_state" CHECK("mirror_refusals"."state" in ('undone', 'rejected', 'lifted'))
);
--> statement-breakpoint
CREATE INDEX `mirror_refusals_at` ON `mirror_refusals` (`owner_id`,`at`);--> statement-breakpoint
ALTER TABLE `mirror_inbox` ADD `run_id` text;--> statement-breakpoint
ALTER TABLE `mirror_memories` ADD `last_change_id` text;--> statement-breakpoint
ALTER TABLE `owners` ADD `memory_mode` text DEFAULT 'approve' NOT NULL;