-- 免费试用从「游客」改为「登录用户」。
-- 游客通道（IP + 浏览器指纹 + 全站总量）依赖可伪造的指纹与可轮换的 IP，
-- 本质上是给陌生人开一条无账号的花钱通道；登录用户有账号做唯一身份，
-- 计数天然按人，防刷成本低一个数量级。

-- 1) 设置项改名：语义变成「登录用户免费试用」，默认仍为关闭
ALTER TABLE image_setting RENAME COLUMN guest_enabled TO free_trial_enabled;
ALTER TABLE image_setting RENAME COLUMN guest_daily_limit TO free_trial_daily_limit;
ALTER TABLE image_setting RENAME COLUMN guest_total_daily_limit TO free_trial_total_daily_limit;
-- 冷却时间对登录用户没有意义（每人每天次数本身就是硬上限），直接去掉
ALTER TABLE image_setting DROP COLUMN guest_cooldown_seconds;

-- 2) 计数表改名：subject 从 'ip:<hmac>' / 'fp:<hmac>' 变为 'user:<id>'
ALTER TABLE image_guest_usage RENAME TO image_free_trial_usage;
DROP INDEX IF EXISTS idx_guest_usage_day;
CREATE INDEX IF NOT EXISTS idx_free_trial_usage_day ON image_free_trial_usage(day);
-- 旧数据是游客维度的，与 user id 不通用，清掉避免混算
DELETE FROM image_free_trial_usage;

-- 3) 任务表标记免费单：失败/超时退款时据此把次数退回去
ALTER TABLE image_job ADD COLUMN is_free_trial INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_image_job_free_trial
  ON image_job(is_free_trial, created_at);
