CREATE TABLE `decision_tracking` (
	`protocol_id` text NOT NULL,
	`item_id` text NOT NULL,
	`owner_email` text NOT NULL,
	`status` text DEFAULT 'offen' NOT NULL,
	`due_date` text DEFAULT '' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`protocol_id`, `item_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_decision_tracking_owner` ON `decision_tracking` (`owner_email`);
