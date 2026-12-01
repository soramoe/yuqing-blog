-- 贡献进度：统计区间 + 可展开的说明卡片。
--
-- count_from / count_to  只统计该时间窗内（闭区间）的兑换，NULL = 不限
-- detail_title/body/images 首页进度条下方的「说明」折叠卡片，图片存 JSON 数组
--
-- 注意 SQLite 的 ALTER TABLE ADD COLUMN 没有 IF NOT EXISTS，
-- 本文件只应执行一次（由迁移表记录）。

ALTER TABLE `site_progress` ADD `count_from` integer;
--> statement-breakpoint
ALTER TABLE `site_progress` ADD `count_to` integer;
--> statement-breakpoint
ALTER TABLE `site_progress` ADD `detail_title` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `site_progress` ADD `detail_body` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `site_progress` ADD `detail_images` text DEFAULT '[]' NOT NULL;
