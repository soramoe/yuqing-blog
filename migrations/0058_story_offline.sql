-- 互动小说下线：删掉它专用的设置表，以及生图配置里只为章节插画存在的那几列。
--
-- 范围：
--   story_setting / story_setting_audit  → 整表删除（站点 Key、每回合积分、免费试玩等）
--   image_setting.story_enabled          → 章节插画的独立开关
--   image_setting.standard_points / hd_points → 章节插画 1K/2K 单价
--     （AI 生图的 studio_points / studio_hd_points 保留，生图页仍按这两列计价）
--
-- 用户内容表不动：story_cloud_save / story_publication / story_tip /
-- story_trial_claim / story_trial_ip_day / story_trial_budget / story_opening_history
-- 留着，功能若重新上线可以直接接上；真要清空另跑一条迁移。
--
-- 顺序注意：**先上代码，再跑这条**。新代码不再读写这些列，旧表结构下照常工作；
-- 反过来（先删列再上代码）旧代码会 SELECT 到不存在的列而报错。

DROP TABLE IF EXISTS `story_setting_audit`;
DROP TABLE IF EXISTS `story_setting`;

ALTER TABLE `image_setting` DROP COLUMN `story_enabled`;
ALTER TABLE `image_setting` DROP COLUMN `standard_points`;
ALTER TABLE `image_setting` DROP COLUMN `hd_points`;
