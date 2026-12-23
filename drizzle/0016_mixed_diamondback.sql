CREATE TABLE `conversation_summary` (
	`root_run_id` text PRIMARY KEY NOT NULL,
	`through_run_id` text NOT NULL,
	`text` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`root_run_id`) REFERENCES `run`(`id`) ON UPDATE no action ON DELETE cascade
);
