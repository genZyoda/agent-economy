PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_mirror_briefs` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`run_id` text NOT NULL,
	`agent` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`items` text DEFAULT '[]' NOT NULL,
	`blocks` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_briefs_kind" CHECK("__new_mirror_briefs"."kind" in ('digest', 'reading', 'stock', 'checkin', 'journal', 'note', 'queue', 'log'))
);
--> statement-breakpoint
INSERT INTO `__new_mirror_briefs`("owner_id", "id", "run_id", "agent", "kind", "title", "body", "items", "blocks", "created_at") SELECT "owner_id", "id", "run_id", "agent", "kind", "title", "body", "items", "blocks", "created_at" FROM `mirror_briefs`;--> statement-breakpoint
DROP TABLE `mirror_briefs`;--> statement-breakpoint
ALTER TABLE `__new_mirror_briefs` RENAME TO `mirror_briefs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `mirror_briefs_created` ON `mirror_briefs` (`owner_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `mirror_briefs_run` ON `mirror_briefs` (`owner_id`,`run_id`);--> statement-breakpoint
CREATE INDEX `mirror_briefs_kind` ON `mirror_briefs` (`owner_id`,`kind`,`created_at`);