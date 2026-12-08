CREATE TABLE `integrations` (
	`owner_id` text NOT NULL,
	`machine` text NOT NULL,
	`source` text NOT NULL,
	`app` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`last_used_at` text,
	`reported_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `machine`, `source`, `app`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "integrations_source" CHECK("integrations"."source" in ('claude-code', 'codex', 'opencode', 't3code', 'other')),
	CONSTRAINT "integrations_kind" CHECK("integrations"."kind" in ('mcp', 'custom')),
	CONSTRAINT "integrations_status" CHECK("integrations"."status" in ('ok', 'needs-auth', 'failed'))
);
--> statement-breakpoint
CREATE INDEX `integrations_reported` ON `integrations` (`owner_id`,`reported_at`);