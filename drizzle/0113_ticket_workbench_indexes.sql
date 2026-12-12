CREATE INDEX IF NOT EXISTS `work_runs_ticket_idx` ON `work_runs` (`ticket`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `todo_events_ticket_event_idx` ON `todo_events` (`ticket`, `event`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `todo_time_ticket_idx` ON `todo_time` (`ticket`);
