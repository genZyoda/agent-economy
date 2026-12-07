CREATE TABLE `telemetry_failures` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`at` text NOT NULL,
	CONSTRAINT "telemetry_failures_kind" CHECK("telemetry_failures"."kind" in ('mirror', 'mcp', 'oauth', 'pages', 'hooks', 'other'))
);
--> statement-breakpoint
CREATE INDEX `telemetry_failures_at` ON `telemetry_failures` (`at`);