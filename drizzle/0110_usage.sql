-- What was used (docs/usage.md): names and counts only, never a text of yours. One row per use (kept 90 days) and a day's
-- totals per thing (kept two years). ref: which one of several (a page's number); via: how it started (a click, a view, the clock).
CREATE TABLE `usage_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text NOT NULL,
	`day` text NOT NULL,
	`hour` integer NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`ref` text DEFAULT '' NOT NULL,
	`via` text DEFAULT '' NOT NULL,
	`ms` integer,
	`ok` integer DEFAULT 1 NOT NULL
);--> statement-breakpoint
CREATE INDEX `usage_events_at_idx` ON `usage_events` (`at`);--> statement-breakpoint
CREATE INDEX `usage_events_what_idx` ON `usage_events` (`kind`, `name`, `at`);--> statement-breakpoint
CREATE TABLE `usage_days` (
	`day` text NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`ref` text DEFAULT '' NOT NULL,
	`via` text DEFAULT '' NOT NULL,
	`n` integer DEFAULT 0 NOT NULL,
	`fails` integer DEFAULT 0 NOT NULL,
	`ms` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `kind`, `name`, `ref`, `via`)
);
