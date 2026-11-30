-- Time booked on a ticket itself (not on one of its todos): todo_id 0, the ticket's key here.
ALTER TABLE `todo_time` ADD `ticket` text;--> statement-breakpoint
CREATE INDEX `todo_time_ticket_idx` ON `todo_time` (`ticket`);
