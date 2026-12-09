ALTER TABLE `mirror_runs` ADD `review_url` text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX `mirror_runs_open` ON `mirror_runs` (`owner_id`,`status`);