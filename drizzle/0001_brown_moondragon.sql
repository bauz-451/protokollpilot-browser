CREATE TABLE `protocol_recoveries` (
	`id` text PRIMARY KEY NOT NULL,
	`protocol_id` text NOT NULL,
	`owner_email` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_protocol_recoveries_owner_protocol_created` ON `protocol_recoveries` (`owner_email`,`protocol_id`,`created_at`);