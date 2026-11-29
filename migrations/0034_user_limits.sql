-- 单用户每日生图上限：0 表示不限制。
-- 失败任务同样计数，避免「失败退款 → 无限重试」把全站每日额度刷光。
ALTER TABLE `image_setting`
ADD COLUMN `user_daily_limit` INTEGER NOT NULL DEFAULT 30;

-- 提示词翻译的按天计数。原来只在 isolate 内存里限流，多实例等于多份额度，
-- 落一张小表才能跨实例约束（每次翻译约 9 neurons，属于真实成本）。
CREATE TABLE IF NOT EXISTS `image_translate_usage` (
  `user_id` TEXT NOT NULL,
  `day` TEXT NOT NULL,
  `calls` INTEGER NOT NULL DEFAULT 0,
  `updated_at` INTEGER NOT NULL,
  PRIMARY KEY (`user_id`, `day`)
);
