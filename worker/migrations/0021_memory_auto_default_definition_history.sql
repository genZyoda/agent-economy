CREATE TABLE `mirror_definition_changes` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`at` text NOT NULL,
	`name` text NOT NULL,
	`before` text,
	`after` text,
	`via` text NOT NULL,
	`source` text DEFAULT '' NOT NULL,
	`agent` text DEFAULT '' NOT NULL,
	`run_id` text,
	`reason` text DEFAULT '' NOT NULL,
	`undone_at` text,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_definition_changes_via" CHECK("mirror_definition_changes"."via" in ('applied', 'direct', 'approved', 'owner', 'undo'))
);
--> statement-breakpoint
CREATE INDEX `mirror_definition_changes_at` ON `mirror_definition_changes` (`owner_id`,`at`);--> statement-breakpoint
ALTER TABLE `mirror_agents` ADD `last_change_id` text;--> statement-breakpoint
ALTER TABLE `owners` ADD `memory_mode_switched_at` integer;