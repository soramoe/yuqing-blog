-- AI 中转站：渠道 / 模型 / 用户密钥 / 余额 / 用量账本
-- 定价单位统一为「元 / 百万 tokens」，模型倍率与分组倍率在此之上相乘。

CREATE TABLE IF NOT EXISTS `relay_channel` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `base_url` text NOT NULL,
  `api_key` text NOT NULL DEFAULT '',
  `priority` integer NOT NULL DEFAULT 100,
  `enabled` integer NOT NULL DEFAULT 1,
  `timeout_ms` integer NOT NULL DEFAULT 120000,
  `note` text NOT NULL DEFAULT '',
  `last_ok_at` integer,
  `last_error` text NOT NULL DEFAULT '',
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);

CREATE INDEX IF NOT EXISTS `relay_channel_enabled_idx`
  ON `relay_channel` (`enabled`, `priority`);

CREATE TABLE IF NOT EXISTS `relay_model` (
  `id` text PRIMARY KEY NOT NULL,
  `channel_id` text NOT NULL,
  `model_id` text NOT NULL,
  `public_name` text NOT NULL DEFAULT '',
  `input_price` real NOT NULL DEFAULT 0,
  `output_price` real NOT NULL DEFAULT 0,
  `model_ratio` real NOT NULL DEFAULT 1,
  `enabled` integer NOT NULL DEFAULT 0,
  `context_length` integer NOT NULL DEFAULT 0,
  `capabilities` text NOT NULL DEFAULT 'chat',
  `sort_order` integer NOT NULL DEFAULT 100,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  FOREIGN KEY (`channel_id`) REFERENCES `relay_channel` (`id`) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS `relay_model_channel_model_unique`
  ON `relay_model` (`channel_id`, `model_id`);

CREATE INDEX IF NOT EXISTS `relay_model_enabled_idx`
  ON `relay_model` (`enabled`, `sort_order`);

CREATE TABLE IF NOT EXISTS `relay_api_key` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `name` text NOT NULL DEFAULT '',
  `key_hash` text NOT NULL,
  `key_prefix` text NOT NULL,
  `group_ratio` real NOT NULL DEFAULT 1,
  `daily_limit_micro` integer NOT NULL DEFAULT 0,
  `status` text NOT NULL DEFAULT 'active',
  `last_used_at` integer,
  `expires_at` integer,
  `created_at` integer NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `user` (`id`) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS `relay_api_key_hash_unique`
  ON `relay_api_key` (`key_hash`);

CREATE INDEX IF NOT EXISTS `relay_api_key_user_idx`
  ON `relay_api_key` (`user_id`, `created_at`);

-- 中转站专用余额：把积分（1 积分 = 1 分钱）按 1:10000 划转成微积分后精确记账
CREATE TABLE IF NOT EXISTS `relay_account` (
  `user_id` text PRIMARY KEY NOT NULL,
  `micro_balance` integer NOT NULL DEFAULT 0,
  `total_spent_micro` integer NOT NULL DEFAULT 0,
  `updated_at` integer NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `user` (`id`) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS `relay_usage_log` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `key_id` text NOT NULL,
  `channel_id` text,
  `model` text NOT NULL,
  `prompt_tokens` integer NOT NULL DEFAULT 0,
  `completion_tokens` integer NOT NULL DEFAULT 0,
  `micro_cost` integer NOT NULL DEFAULT 0,
  `status` text NOT NULL DEFAULT 'running',
  `http_status` integer NOT NULL DEFAULT 0,
  `latency_ms` integer NOT NULL DEFAULT 0,
  `is_stream` integer NOT NULL DEFAULT 0,
  `error_message` text NOT NULL DEFAULT '',
  `created_at` integer NOT NULL
);

CREATE INDEX IF NOT EXISTS `relay_usage_log_user_created_idx`
  ON `relay_usage_log` (`user_id`, `created_at`);

CREATE INDEX IF NOT EXISTS `relay_usage_log_key_created_idx`
  ON `relay_usage_log` (`key_id`, `created_at`);

CREATE INDEX IF NOT EXISTS `relay_usage_log_status_idx`
  ON `relay_usage_log` (`status`, `created_at`);
