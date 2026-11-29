-- 生图提示词英译总开关：1 开启（默认）、0 关闭。
-- 关闭后生图页不再显示翻译入口，翻译接口返回 503，服务端也不做兜底翻译。
-- 注意：ALTER TABLE ADD COLUMN 不能重复执行，本迁移只跑一次。
ALTER TABLE `image_setting`
ADD COLUMN `translate_enabled` INTEGER NOT NULL DEFAULT 1;
