ALTER TABLE `mirror_memory_log` ADD `run_id` text;--> statement-breakpoint
CREATE INDEX `mirror_memory_log_run` ON `mirror_memory_log` (`owner_id`,`run_id`,`at`);