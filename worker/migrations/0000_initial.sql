CREATE TABLE `idempotency_keys` (
	`owner_id` text NOT NULL,
	`caller` text NOT NULL,
	`operation` text NOT NULL,
	`key` text NOT NULL,
	`request_hash` text NOT NULL,
	`response` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`owner_id`, `caller`, `operation`, `key`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idempotency_expiry` ON `idempotency_keys` (`created_at`);--> statement-breakpoint
CREATE TABLE `kit_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`label` text NOT NULL,
	`token_hash` text NOT NULL,
	`scopes` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `kit_tokens_token_hash_unique` ON `kit_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `kit_tokens_label` ON `kit_tokens` (`owner_id`,`label`,`revoked_at`);--> statement-breakpoint
CREATE TABLE `login_links` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `login_links_expiry` ON `login_links` (`expires_at`);--> statement-breakpoint
CREATE TABLE `mirror_agents` (
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text NOT NULL,
	`prompt` text NOT NULL,
	`namespace` text NOT NULL,
	`tools` text,
	`cadence_hours` integer,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	PRIMARY KEY(`owner_id`, `name`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `mirror_events` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`harness` text NOT NULL,
	`session_id` text NOT NULL,
	`kind` text NOT NULL,
	`agent` text DEFAULT '' NOT NULL,
	`cwd` text DEFAULT '' NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`at` text NOT NULL,
	`received_at` text NOT NULL,
	`processed_at` text,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_events_kind" CHECK("mirror_events"."kind" in ('session_start', 'user', 'assistant', 'subagent', 'session_end'))
);
--> statement-breakpoint
CREATE INDEX `mirror_events_pending` ON `mirror_events` (`owner_id`,`processed_at`,`received_at`);--> statement-breakpoint
CREATE INDEX `mirror_events_session` ON `mirror_events` (`owner_id`,`session_id`,`at`);--> statement-breakpoint
CREATE TABLE `mirror_inbox` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`kind` text NOT NULL,
	`namespace` text NOT NULL,
	`payload` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`source` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`decision_note` text DEFAULT '' NOT NULL,
	`result_id` text,
	`created_at` text NOT NULL,
	`decided_at` text,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_inbox_kind" CHECK("mirror_inbox"."kind" in ('memory', 'pin', 'update', 'forget', 'agent', 'recommendation')),
	CONSTRAINT "mirror_inbox_status" CHECK("mirror_inbox"."status" in ('pending', 'approved', 'rejected'))
);
--> statement-breakpoint
CREATE INDEX `mirror_inbox_status` ON `mirror_inbox` (`owner_id`,`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `mirror_memories` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`namespace` text NOT NULL,
	`type` text NOT NULL,
	`body` text NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`source` text DEFAULT '' NOT NULL,
	`reinforcements` integer DEFAULT 0 NOT NULL,
	`last_reinforced_at` text,
	`last_used_at` text,
	`applied_from` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_memories_type" CHECK("mirror_memories"."type" in ('fact', 'rule', 'procedure', 'preference', 'decision', 'interest', 'voice', 'persona'))
);
--> statement-breakpoint
CREATE INDEX `mirror_memories_namespace` ON `mirror_memories` (`owner_id`,`namespace`,`pinned`);--> statement-breakpoint
CREATE TABLE `mirror_runs` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`agent` text NOT NULL,
	`status` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`needs_decision` text DEFAULT '' NOT NULL,
	`decision` text DEFAULT '' NOT NULL,
	`harness` text DEFAULT '' NOT NULL,
	`session_id` text DEFAULT '' NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`decided_at` text,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_runs_status" CHECK("mirror_runs"."status" in ('running', 'done', 'failed', 'needs_decision'))
);
--> statement-breakpoint
CREATE INDEX `mirror_runs_agent` ON `mirror_runs` (`owner_id`,`agent`,`started_at`);--> statement-breakpoint
CREATE INDEX `mirror_runs_started` ON `mirror_runs` (`owner_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `mirror_signals` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`source` text NOT NULL,
	`metric` text NOT NULL,
	`value` real,
	`note` text DEFAULT '' NOT NULL,
	`at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `mirror_signals_metric` ON `mirror_signals` (`owner_id`,`metric`,`at`);--> statement-breakpoint
CREATE TABLE `oauth_consents` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`client_id` text NOT NULL,
	`client_name` text NOT NULL,
	`redirect_uri` text NOT NULL,
	`resource` text NOT NULL,
	`scopes` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `oauth_consents_owner` ON `oauth_consents` (`owner_id`,`revoked_at`);--> statement-breakpoint
CREATE TABLE `owners` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sessions_expiry` ON `sessions` (`expires_at`);