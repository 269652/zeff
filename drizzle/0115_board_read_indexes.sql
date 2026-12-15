-- What a board reads for each of its rows, by an index: a ticket by its key in any case (which board, which repo), the newest merge
-- requests (not every comment walked through for them), the latest runs that analyzed the tickets.
CREATE INDEX IF NOT EXISTS `jira_tickets_key_upper_idx` ON `jira_tickets` (upper(`key`));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `gitlab_items_kind_updated_idx` ON `gitlab_items` (`kind`, `updated_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `board_runs_status_id_idx` ON `board_runs` (`status`, `id`);
