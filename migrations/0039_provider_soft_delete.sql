-- 删除供应商改为「有历史记录就归档」
--
-- image_attempt.provider_id 是 ON DELETE restrict，只要供应商被调用过一次，
-- 物理删除就撞外键 → 后台报「存在关联的生成记录，无法删除」，
-- 而历史任务也会失去供应商溯源。加一列标记归档：后台列表与路由都不再返回它，
-- 历史记录保持完整。
ALTER TABLE image_provider ADD COLUMN deleted_at INTEGER;

CREATE INDEX IF NOT EXISTS image_provider_deleted_idx
  ON image_provider(deleted_at);
