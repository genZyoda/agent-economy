ALTER TABLE `mirror_events` ADD `repo` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_events` ADD `traffic` text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX `mirror_events_kind` ON `mirror_events` (`owner_id`,`kind`,`at`);--> statement-breakpoint
ALTER TABLE `mirror_memory_log` ADD `harness` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_memory_log` ADD `repo` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_memory_log` ADD `source` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_memory_log` ADD `traffic` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_memory_log` ADD `context_chars` integer;--> statement-breakpoint
CREATE INDEX `mirror_memory_log_session` ON `mirror_memory_log` (`owner_id`,`session_id`,`op`);