ALTER TABLE `mirror_agents` ADD `model` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_agents` ADD `effort` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `mirror_runs` ADD `cache_read_tokens` integer;--> statement-breakpoint
ALTER TABLE `mirror_runs` ADD `cache_write_tokens` integer;