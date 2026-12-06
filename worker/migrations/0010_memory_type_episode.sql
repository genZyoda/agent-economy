PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_mirror_memories` (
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
	`agent` text DEFAULT '' NOT NULL,
	`source_brief_id` text,
	`last_change_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mirror_memories_type" CHECK("__new_mirror_memories"."type" in ('fact', 'rule', 'procedure', 'preference', 'decision', 'interest', 'voice', 'persona', 'episode'))
);
--> statement-breakpoint
INSERT INTO `__new_mirror_memories`("owner_id", "id", "namespace", "type", "body", "pinned", "source", "reinforcements", "last_reinforced_at", "last_used_at", "applied_from", "agent", "source_brief_id", "last_change_id", "created_at", "updated_at", "deleted_at", "version") SELECT "owner_id", "id", "namespace", "type", "body", "pinned", "source", "reinforcements", "last_reinforced_at", "last_used_at", "applied_from", "agent", "source_brief_id", "last_change_id", "created_at", "updated_at", "deleted_at", "version" FROM `mirror_memories`;--> statement-breakpoint
DROP TABLE `mirror_memories`;--> statement-breakpoint
ALTER TABLE `__new_mirror_memories` RENAME TO `mirror_memories`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `mirror_memories_namespace` ON `mirror_memories` (`owner_id`,`namespace`,`pinned`);--> statement-breakpoint
CREATE INDEX `mirror_memories_brief` ON `mirror_memories` (`owner_id`,`source_brief_id`);