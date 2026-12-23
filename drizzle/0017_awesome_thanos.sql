CREATE TABLE `delegation` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`issue_id` text NOT NULL,
	`stage` text NOT NULL,
	`conversation_id` text,
	`worktree_id` text,
	`blocked_kind` text,
	`message` text,
	`judged_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`issue_id`) REFERENCES `issue`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`worktree_id`) REFERENCES `worktree`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `delegation_issue_idx` ON `delegation` (`issue_id`);--> statement-breakpoint
CREATE INDEX `delegation_workspace_stage_idx` ON `delegation` (`workspace_id`,`stage`);--> statement-breakpoint
CREATE INDEX `delegation_conversation_idx` ON `delegation` (`conversation_id`);--> statement-breakpoint
CREATE TABLE `delegation_policy` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`permission` text DEFAULT 'edit' NOT NULL,
	`disabled_reason` text,
	`consecutive_failures` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `worktree` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`repo_id` text NOT NULL,
	`issue_id` text NOT NULL,
	`path` text NOT NULL,
	`branch` text NOT NULL,
	`base_commit` text NOT NULL,
	`created_at` integer NOT NULL,
	`removed_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`repo_id`) REFERENCES `repo`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `worktree_repo_idx` ON `worktree` (`repo_id`);--> statement-breakpoint
CREATE INDEX `worktree_issue_idx` ON `worktree` (`issue_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `worktree_path_idx` ON `worktree` (`path`);--> statement-breakpoint
ALTER TABLE `repo` ADD `setup_command` text;