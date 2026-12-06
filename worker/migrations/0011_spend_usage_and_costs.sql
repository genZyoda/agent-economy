CREATE TABLE `spend_costs` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`amount_usd` real NOT NULL,
	`cadence` text NOT NULL,
	`started_on` text NOT NULL,
	`ended_on` text,
	`note` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "spend_costs_kind" CHECK("spend_costs"."kind" in ('subscription', 'api', 'cloud', 'other')),
	CONSTRAINT "spend_costs_cadence" CHECK("spend_costs"."cadence" in ('monthly', 'yearly', 'once'))
);
--> statement-breakpoint
CREATE TABLE `spend_usage` (
	`owner_id` text NOT NULL,
	`harness` text NOT NULL,
	`session_id` text NOT NULL,
	`model` text NOT NULL,
	`project` text DEFAULT '' NOT NULL,
	`day` text NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cache_read_tokens` integer DEFAULT 0 NOT NULL,
	`cache_write_tokens` integer DEFAULT 0 NOT NULL,
	`reasoning_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`cost_reported` integer DEFAULT false NOT NULL,
	`billing` text DEFAULT 'unknown' NOT NULL,
	`plan` text DEFAULT '' NOT NULL,
	`received_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `harness`, `session_id`, `model`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "spend_usage_harness" CHECK("spend_usage"."harness" in ('claude-code', 'codex', 'opencode', 'grok', 'other')),
	CONSTRAINT "spend_usage_billing" CHECK("spend_usage"."billing" in ('plan', 'metered', 'unknown'))
);
--> statement-breakpoint
CREATE INDEX `spend_usage_day` ON `spend_usage` (`owner_id`,`day`);--> statement-breakpoint
CREATE INDEX `spend_usage_session` ON `spend_usage` (`owner_id`,`session_id`);