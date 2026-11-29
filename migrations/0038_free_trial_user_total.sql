-- 免费试用补「每位用户累计上限」。
-- 站长反馈：只有「每天 N 次」，没法控制一个账号在试用期内总共拿几张；
-- 批量注册的账号每天都能再领一次，累计口径才是真正的成本闸门。
-- 0 表示不限（保持旧行为），默认 0，不影响现有配置。

ALTER TABLE image_setting
  ADD COLUMN free_trial_user_total_limit INTEGER NOT NULL DEFAULT 0;

-- 累计计数单独一张表，不能从 image_free_trial_usage 现算：
-- 那张表有「14 天前的行」懒清理，累加会被削掉，用户过一阵又能白拿。
CREATE TABLE IF NOT EXISTS image_free_trial_total (
  subject TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
