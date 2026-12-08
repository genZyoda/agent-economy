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
	`namespaces` text DEFAULT '[]' NOT NULL,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_memory_log_op" CHECK("__new_mirror_memory_log"."op" in ('inject', 'recall', 'remember', 'reinforce', 'reject', 'propose', 'approve', 'archive', 'missed', 'brief', 'react', 'answer'))
);
--> statement-breakpoint
INSERT INTO `__new_mirror_memory_log`("owner_id", "id", "at", "op", "session_id", "agent", "memory_ids", "query", "outcome", "reason", "run_id", "namespaces") SELECT "owner_id", "id", "at", "op", "session_id", "agent", "memory_ids", "query", "outcome", "reason", "run_id", "namespaces" FROM `mirror_memory_log`;--> statement-breakpoint
DROP TABLE `mirror_memory_log`;--> statement-breakpoint
ALTER TABLE `__new_mirror_memory_log` RENAME TO `mirror_memory_log`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `mirror_memory_log_at` ON `mirror_memory_log` (`owner_id`,`at`);--> statement-breakpoint
CREATE INDEX `mirror_memory_log_run` ON `mirror_memory_log` (`owner_id`,`run_id`,`at`);--> statement-breakpoint
CREATE INDEX `mirror_memory_log_op` ON `mirror_memory_log` (`owner_id`,`op`,`at`);--> statement-breakpoint
CREATE INDEX `mirror_memory_log_agent` ON `mirror_memory_log` (`owner_id`,`agent`,`at`);