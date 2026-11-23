ALTER TABLE `kit_tokens` ADD `key_fingerprint` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `login_links` ADD `key_fingerprint` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `oauth_consents` ADD `key_fingerprint` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `sessions` ADD `key_fingerprint` text DEFAULT '' NOT NULL;