-- 首页贡献进度条。
--
-- 站长在后台 /admin/points/ 设置目标金额、货币符号和用途，首页顶栏下方
-- 显示「已达成 / 目标」进度条。进度 = 手动调整 + 已兑换积分按比例折算，
-- 只统计 point_redemption_code（批次生成的积分兑换码）的兑换，
-- 活动兑换码（point_campaign_code）不计入。
--
-- 单行配置表，id 固定为 1。
--   target_cents    目标金额，单位「分」，0 = 不展示
--   manual_cents    手动调整值，单位「分」，可为负
--   points_per_yuan 换算比例：多少积分折 1 元，默认 100
--   currency        货币符号，默认 ¥
--   purpose         进度条下方的用途说明
--
-- 进度按需聚合计算，不落冗余计数，兑换失败/回滚都不会把数字带偏。

CREATE TABLE IF NOT EXISTS `site_progress` (
  `id` integer PRIMARY KEY NOT NULL,
  `enabled` integer NOT NULL DEFAULT 0,
  `currency` text NOT NULL DEFAULT '¥',
  `target_cents` integer NOT NULL DEFAULT 0,
  `manual_cents` integer NOT NULL DEFAULT 0,
  `points_per_yuan` integer NOT NULL DEFAULT 100,
  `purpose` text NOT NULL DEFAULT '',
  `updated_by_user_id` text,
  `updated_at` integer NOT NULL DEFAULT 0,
  CONSTRAINT `site_progress_target_nonnegative` CHECK (`target_cents` >= 0),
  CONSTRAINT `site_progress_ratio_positive` CHECK (`points_per_yuan` > 0)
);
--> statement-breakpoint
INSERT OR IGNORE INTO `site_progress`
  (`id`, `enabled`, `currency`, `target_cents`, `manual_cents`,
   `points_per_yuan`, `purpose`, `updated_at`)
VALUES (1, 0, '¥', 0, 0, 100, '', 0);
--> statement-breakpoint

-- 排除名单：这里的用户兑换积分码不计入进度（刷数据的测试号等）
CREATE TABLE IF NOT EXISTS `site_progress_excluded_user` (
  `user_id` text PRIMARY KEY NOT NULL,
  `created_at` integer NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint

-- 进度只按 redeemed_at 非空的码聚合，部分索引避免全表扫描
CREATE INDEX IF NOT EXISTS `point_redemption_code_redeemed_at_idx`
  ON `point_redemption_code` (`redeemed_at`)
  WHERE `redeemed_at` IS NOT NULL;
