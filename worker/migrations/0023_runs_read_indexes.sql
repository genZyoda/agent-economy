CREATE INDEX `mirror_runs_job` ON `mirror_runs` (`owner_id`,`agent`,`job`,`started_at`);--> statement-breakpoint
CREATE INDEX `mirror_runs_status` ON `mirror_runs` (`owner_id`,`status`,`started_at`);--> statement-breakpoint
CREATE INDEX `mirror_runs_status_finished` ON `mirror_runs` (`owner_id`,`status`,`finished_at`);