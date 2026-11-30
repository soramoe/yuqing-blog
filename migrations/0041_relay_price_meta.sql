-- 中转站模型展示与缓存计价补充字段
-- 说明：SQLite 的 ADD COLUMN 不支持 IF NOT EXISTS，本迁移只能执行一次。
-- 新列全部带默认值，老数据无需回填：
--   price_*_ref     官方/对照价，用户页渲染成划线价，0 表示不显示
--   price_cache_*   缓存读 / 缓存写(5m) / 缓存写(1h) 单价，0 时回退到输入价
--   badge           卡片角标文案，例如「主推」
--   price_note      卡片脚注，长上下文分级价等说明

ALTER TABLE `relay_model` ADD COLUMN `price_input_ref` real NOT NULL DEFAULT 0;
ALTER TABLE `relay_model` ADD COLUMN `price_output_ref` real NOT NULL DEFAULT 0;
ALTER TABLE `relay_model` ADD COLUMN `price_cache_read` real NOT NULL DEFAULT 0;
ALTER TABLE `relay_model` ADD COLUMN `price_cache_write` real NOT NULL DEFAULT 0;
ALTER TABLE `relay_model` ADD COLUMN `price_cache_write_1h` real NOT NULL DEFAULT 0;
ALTER TABLE `relay_model` ADD COLUMN `badge` text NOT NULL DEFAULT '';
ALTER TABLE `relay_model` ADD COLUMN `price_note` text NOT NULL DEFAULT '';
