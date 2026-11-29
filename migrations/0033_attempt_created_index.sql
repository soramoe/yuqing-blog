-- 生图页每次加载都会查「近 30 分钟的调用结果」来决定服务状态灯，
-- 给 image_attempt.created_at 加索引，避免随记录增长变成全表扫描。
CREATE INDEX IF NOT EXISTS idx_image_attempt_created_at
  ON image_attempt (created_at DESC);
