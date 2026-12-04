CREATE TABLE `protocol_deletions` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_email` text NOT NULL,
	`cleanup_pending` integer DEFAULT 1 NOT NULL,
	`deleted_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
ALTER TABLE `protocols` ADD `revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `protocols` ADD `last_write_id` text;