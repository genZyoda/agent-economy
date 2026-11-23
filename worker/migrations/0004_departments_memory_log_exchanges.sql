CREATE TABLE `mirror_exchanges` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`from_agent` text NOT NULL,
	`to_agent` text NOT NULL,
	`question` text NOT NULL,
	`answer` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`run_id` text DEFAULT '' NOT NULL,
	`thread_url` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`answered_at` text,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_exchanges_status" CHECK("mirror_exchanges"."status" in ('open', 'answered'))
);
--> statement-breakpoint
CREATE INDEX `mirror_exchanges_created` ON `mirror_exchanges` (`owner_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `mirror_exchanges_to` ON `mirror_exchanges` (`owner_id`,`to_agent`,`created_at`);--> statement-breakpoint
CREATE INDEX `mirror_exchanges_from` ON `mirror_exchanges` (`owner_id`,`from_agent`,`created_at`);--> statement-breakpoint
CREATE TABLE `mirror_memory_log` (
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
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_memory_log_op" CHECK("mirror_memory_log"."op" in ('inject', 'recall', 'remember', 'reinforce', 'reject', 'propose', 'approve', 'archive', 'missed'))
);
--> statement-breakpoint
CREATE INDEX `mirror_memory_log_at` ON `mirror_memory_log` (`owner_id`,`at`);--> statement-breakpoint
CREATE INDEX `mirror_memory_log_op` ON `mirror_memory_log` (`owner_id`,`op`,`at`);--> statement-breakpoint
CREATE INDEX `mirror_memory_log_agent` ON `mirror_memory_log` (`owner_id`,`agent`,`at`);--> statement-breakpoint
ALTER TABLE `mirror_agents` ADD `mode` text DEFAULT 'spawned' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_agents` ADD `approval` text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_agents` ADD `routines` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_inbox` ADD `agent` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_memories` ADD `agent` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_runs` ADD `job` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_runs` ADD `thread_url` text DEFAULT '' NOT NULL;