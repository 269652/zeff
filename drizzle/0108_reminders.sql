CREATE TABLE `reminders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`todo_id` integer,
	`text` text NOT NULL,
	`at` text NOT NULL,
	`event_id` integer,
	`announced_at` text,
	`done_at` text,
	`by` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL
);--> statement-breakpoint
CREATE INDEX `reminders_todo_idx` ON `reminders` (`todo_id`);--> statement-breakpoint
CREATE INDEX `reminders_due_idx` ON `reminders` (`done_at`, `at`);
