CREATE TABLE `mirror_view_changes` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`at` text NOT NULL,
	`name` text NOT NULL,
	`before` text,
	`after` text,
	`agent` text DEFAULT '' NOT NULL,
	`run_id` text DEFAULT '' NOT NULL,
	`undoes` text DEFAULT '' NOT NULL,
	`undone_at` text,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `mirror_view_changes_name` ON `mirror_view_changes` (`owner_id`,`name`,`at`);--> statement-breakpoint
CREATE INDEX `mirror_view_changes_at` ON `mirror_view_changes` (`owner_id`,`at`);--> statement-breakpoint
CREATE TABLE `mirror_views` (
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`definition` text NOT NULL,
	`version` integer NOT NULL,
	`agent` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `name`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
