-- 站内信工单化：用户 → 站长的来件走工单会话，站长 → 全站走群发。
--
-- 为什么和 notification 分家：
--   notification 是「一条 -> 一个收件人」的单向通知，没有发送者、没有往返，
--   群发和系统事件继续用它；工单要能来回对话、要能按人算已读、要能关单，
--   结构对不上，硬塞进去会让两边都变形。
--
-- 用户之间的私信本期不做，因此所有会话固定是「一个请求者 + 站长」二方，
-- 不需要 participant 表，未读数直接在会话行上分两侧记。
--
-- 分类：feature（功能建议）/ bug / report（举报）/ account（账号）/ other

CREATE TABLE IF NOT EXISTS `message_setting` (
  `id` integer PRIMARY KEY NOT NULL,
  `enabled` integer NOT NULL DEFAULT 1,
  `max_per_minute` integer NOT NULL DEFAULT 1,
  `max_per_day` integer NOT NULL DEFAULT 20,
  `max_open_threads` integer NOT NULL DEFAULT 5,
  `auto_close_days` integer NOT NULL DEFAULT 14,
  `notice` text NOT NULL DEFAULT '',
  `updated_by_user_id` text,
  `updated_at` integer NOT NULL DEFAULT 0,
  CONSTRAINT `message_setting_minute_positive` CHECK (`max_per_minute` > 0),
  CONSTRAINT `message_setting_day_positive` CHECK (`max_per_day` > 0),
  CONSTRAINT `message_setting_open_positive` CHECK (`max_open_threads` > 0),
  CONSTRAINT `message_setting_autoclose_positive` CHECK (`auto_close_days` > 0)
);
--> statement-breakpoint
INSERT OR IGNORE INTO `message_setting`
  (`id`, `enabled`, `max_per_minute`, `max_per_day`, `max_open_threads`,
   `auto_close_days`, `notice`, `updated_at`)
VALUES (1, 1, 1, 20, 5, 14, '', 0);
--> statement-breakpoint

-- 拉黑名单：until_at 为空 = 永久，过期即自动失效，不需要清理任务
CREATE TABLE IF NOT EXISTS `message_ban` (
  `user_id` text PRIMARY KEY NOT NULL,
  `reason` text NOT NULL DEFAULT '',
  `until_at` integer,
  `created_at` integer NOT NULL,
  `created_by_user_id` text,
  FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `message_thread` (
  `id` text PRIMARY KEY NOT NULL,
  `category` text NOT NULL DEFAULT 'other',
  `subject` text NOT NULL,
  `requester_id` text NOT NULL,
  `page_path` text,
  `status` text NOT NULL DEFAULT 'open',
  -- 最后一条消息是谁发的；用户侧未读靠它 + admin_unread 推导，列表排序也靠它
  `last_sender_role` text NOT NULL DEFAULT 'user',
  -- 两侧未读数，在插入消息与标记已读的同一批语句里增减，不靠触发器（D1 没有）
  `user_unread` integer NOT NULL DEFAULT 0,
  `admin_unread` integer NOT NULL DEFAULT 0,
  `assignee_id` text,
  `first_admin_reply_at` integer,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `last_message_at` integer NOT NULL,
  `closed_at` integer,
  `closed_by_user_id` text,
  CONSTRAINT `message_thread_category` CHECK (
    `category` IN ('feature', 'bug', 'report', 'account', 'other')
  ),
  CONSTRAINT `message_thread_status` CHECK (
    `status` IN ('open', 'replied', 'closed')
  ),
  CONSTRAINT `message_thread_sender_role` CHECK (
    `last_sender_role` IN ('user', 'admin')
  ),
  CONSTRAINT `message_thread_unread_nonnegative` CHECK (
    `user_unread` >= 0 AND `admin_unread` >= 0
  ),
  FOREIGN KEY (`requester_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `message_thread_requester_idx`
  ON `message_thread` (`requester_id`, `last_message_at`);
--> statement-breakpoint
-- 后台待办列表：status + admin_unread 命中后按时间倒排
CREATE INDEX IF NOT EXISTS `message_thread_admin_queue_idx`
  ON `message_thread` (`status`, `admin_unread`, `last_message_at`);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `message` (
  `id` text PRIMARY KEY NOT NULL,
  `thread_id` text NOT NULL,
  `sender_id` text NOT NULL,
  `sender_role` text NOT NULL,
  `body` text NOT NULL,
  `created_at` integer NOT NULL,
  `deleted_at` integer,
  CONSTRAINT `message_sender_role` CHECK (`sender_role` IN ('user', 'admin')),
  FOREIGN KEY (`thread_id`) REFERENCES `message_thread`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `message_thread_created_idx`
  ON `message` (`thread_id`, `created_at`);
--> statement-breakpoint
-- 限流靠这个：sender_id + 时间窗内计数
CREATE INDEX IF NOT EXISTS `message_sender_created_idx`
  ON `message` (`sender_id`, `created_at`);
--> statement-breakpoint

-- 群发批次：发送记录页按批展示，撤回按 batch_id 批量标记 revoked_at
CREATE TABLE IF NOT EXISTS `message_broadcast` (
  `id` text PRIMARY KEY NOT NULL,
  `type` text NOT NULL DEFAULT 'info',
  `title` text NOT NULL,
  `body` text NOT NULL,
  `link` text,
  `target_count` integer NOT NULL DEFAULT 0,
  `created_by_user_id` text NOT NULL,
  `created_at` integer NOT NULL,
  `revoked_at` integer,
  CONSTRAINT `message_broadcast_type` CHECK (
    `type` IN ('info', 'success', 'warning', 'error')
  )
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `message_broadcast_created_idx`
  ON `message_broadcast` (`created_at`);
--> statement-breakpoint

-- notification 补两列：batch_id 归属批次，dedupe_key 防同一事件重复投递
ALTER TABLE `notification` ADD `batch_id` text;
--> statement-breakpoint
ALTER TABLE `notification` ADD `dedupe_key` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `notification_batch_idx`
  ON `notification` (`batch_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `notification_user_dedupe_idx`
  ON `notification` (`user_id`, `dedupe_key`)
  WHERE `dedupe_key` IS NOT NULL;
--> statement-breakpoint
-- 未读列表按 user_id + read_at 走部分索引，别全表扫
CREATE INDEX IF NOT EXISTS `notification_user_unread_idx`
  ON `notification` (`user_id`, `created_at`)
  WHERE `read_at` IS NULL;
--> statement-breakpoint

-- 站外邮件提醒的退订开关。默认开着：站内信没有推送，用户不发信就不会回来，
-- 邮件是唯一的回访通道；关掉之后站长回复只落站内。
ALTER TABLE `user_profile` ADD `message_email` integer NOT NULL DEFAULT 1;
