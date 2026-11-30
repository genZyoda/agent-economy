CREATE TABLE `mirror_briefs` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`run_id` text NOT NULL,
	`agent` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`items` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_briefs_kind" CHECK("mirror_briefs"."kind" in ('digest', 'reading', 'stock', 'checkin', 'journal', 'note'))
);
--> statement-breakpoint
CREATE INDEX `mirror_briefs_created` ON `mirror_briefs` (`owner_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `mirror_briefs_run` ON `mirror_briefs` (`owner_id`,`run_id`);--> statement-breakpoint
CREATE INDEX `mirror_briefs_kind` ON `mirror_briefs` (`owner_id`,`kind`,`created_at`);--> statement-breakpoint
CREATE TABLE `mirror_reactions` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`brief_id` text NOT NULL,
	`item_key` text,
	`reaction` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`memory_id` text,
	`created_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_reactions_reaction" CHECK("mirror_reactions"."reaction" in ('more', 'less', 'saved', 'skipped'))
);
--> statement-breakpoint
CREATE INDEX `mirror_reactions_brief` ON `mirror_reactions` (`owner_id`,`brief_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `mirror_reactions_created` ON `mirror_reactions` (`owner_id`,`created_at`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_mirror_memory_log` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`at` text NOT NULL,
	`op` text NOT NULL,
	`session_id` text DEFAULT '' NOT NULL,
	`agent` text DEFAULT '' NOT NULL,
	`memory_ids` text DEFAULT '[]' NOT NULL,
	`query` text DEFAULT '' NOT NULL,
	`outcome` text DEFAULT '' NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`run_id` text,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_memory_log_op" CHECK("__new_mirror_memory_log"."op" in ('inject', 'recall', 'remember', 'reinforce', 'reject', 'propose', 'approve', 'archive', 'missed', 'brief', 'react'))
);
--> statement-breakpoint
INSERT INTO `__new_mirror_memory_log`("owner_id", "id", "at", "op", "session_id", "agent", "memory_ids", "query", "outcome", "reason", "run_id") SELECT "owner_id", "id", "at", "op", "session_id", "agent", "memory_ids", "query", "outcome", "reason", "run_id" FROM `mirror_memory_log`;--> statement-breakpoint
DROP TABLE `mirror_memory_log`;--> statement-breakpoint
ALTER TABLE `__new_mirror_memory_log` RENAME TO `mirror_memory_log`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `mirror_memory_log_at` ON `mirror_memory_log` (`owner_id`,`at`);--> statement-breakpoint
CREATE INDEX `mirror_memory_log_run` ON `mirror_memory_log` (`owner_id`,`run_id`,`at`);--> statement-breakpoint
CREATE INDEX `mirror_memory_log_op` ON `mirror_memory_log` (`owner_id`,`op`,`at`);--> statement-breakpoint
CREATE INDEX `mirror_memory_log_agent` ON `mirror_memory_log` (`owner_id`,`agent`,`at`);--> statement-breakpoint
ALTER TABLE `mirror_memories` ADD `source_brief_id` text;--> statement-breakpoint
CREATE INDEX `mirror_memories_brief` ON `mirror_memories` (`owner_id`,`source_brief_id`);--> statement-breakpoint
ALTER TABLE `mirror_runs` ADD `input_tokens` integer;--> statement-breakpoint
ALTER TABLE `mirror_runs` ADD `output_tokens` integer;--> statement-breakpoint
ALTER TABLE `mirror_runs` ADD `cost_usd` real;--> statement-breakpoint
ALTER TABLE `mirror_runs` ADD `model` text DEFAULT '' NOT NULL;