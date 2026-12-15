-- When each source's items came (source-health.ts, once a minute per account): read from an index, not every mail, ticket and merge
-- request read through its long texts for its folder and its times — seconds that held the server each minute.
CREATE INDEX IF NOT EXISTS `emails_received_folder_idx` ON `emails` (`received_at`, `folder`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `jira_tickets_updated_idx` ON `jira_tickets` (`updated_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `gitlab_items_arrival_idx` ON `gitlab_items` (`updated_at`, `created_at`);
