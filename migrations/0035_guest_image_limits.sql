-- 游客免费生图：后台可配额度 + 按 IP / 浏览器指纹计数
-- 默认关闭：这类功能直接消耗供应商成本，必须站长显式开启。

ALTER TABLE image_setting ADD COLUMN guest_enabled INTEGER NOT NULL DEFAULT 0;
-- 每个访客（IP 与指纹各算一层）每天可免费生成几次
ALTER TABLE image_setting ADD COLUMN guest_daily_limit INTEGER NOT NULL DEFAULT 1;
-- 全站游客每天总次数，防止换 IP 分布式刷
ALTER TABLE image_setting ADD COLUMN guest_total_daily_limit INTEGER NOT NULL DEFAULT 20;
-- 同一访客两次生成的最小间隔（秒），挡住脚本连点
ALTER TABLE image_setting ADD COLUMN guest_cooldown_seconds INTEGER NOT NULL DEFAULT 60;

CREATE TABLE IF NOT EXISTS image_guest_usage (
  day TEXT NOT NULL,
  -- 'ip:<hmac>' 或 'fp:<hmac>'，不存明文 IP，也不存用户上报的原始指纹
  subject TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (day, subject)
);

CREATE INDEX IF NOT EXISTS idx_guest_usage_day ON image_guest_usage(day);
