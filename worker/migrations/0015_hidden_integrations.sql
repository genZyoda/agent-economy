CREATE TABLE `hidden_integrations` (
	`owner_id` text NOT NULL,
	`app` text NOT NULL,
	`hidden_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `app`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
