CREATE TABLE `mirror_draft_comments` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`draft_id` text NOT NULL,
	`version` integer NOT NULL,
	`body` text NOT NULL,
	`created_at` text NOT NULL,
	`addressed_version` integer,
	`addressed_at` text,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `mirror_draft_comments_draft` ON `mirror_draft_comments` (`owner_id`,`draft_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `mirror_draft_versions` (
	`owner_id` text NOT NULL,
	`draft_id` text NOT NULL,
	`version` integer NOT NULL,
	`title` text NOT NULL,
	`status` text NOT NULL,
	`body` text NOT NULL,
	`link` text DEFAULT '' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`agent` text NOT NULL,
	`run_id` text DEFAULT '' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `draft_id`, `version`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_draft_versions_status" CHECK("mirror_draft_versions"."status" in ('research', 'notes', 'rough', 'final'))
);
--> statement-breakpoint
CREATE TABLE `mirror_drafts` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`title` text NOT NULL,
	`status` text NOT NULL,
	`body` text NOT NULL,
	`link` text DEFAULT '' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`agent` text NOT NULL,
	`run_id` text DEFAULT '' NOT NULL,
	`version` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`active_at` text NOT NULL,
	`touch` text NOT NULL,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_drafts_status" CHECK("mirror_drafts"."status" in ('research', 'notes', 'rough', 'final'))
);
--> statement-breakpoint
CREATE INDEX `mirror_drafts_updated` ON `mirror_drafts` (`owner_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `mirror_drafts_active` ON `mirror_drafts` (`owner_id`,`active_at`);