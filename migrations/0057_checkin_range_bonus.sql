-- 每日签到：固定 5 分改成「区间随机 + 周末/节日加成」，并给出可审计的明细。
--
-- 发放公式（服务端一处实现，见 src/lib/points.ts 的 computeCheckinAward）：
--   total = randomInt(min,max) + 周末加成 + 节日加成
--   周六/周日分别配置；节日加成按天写进 checkin_calendar，可被单日覆盖；
--   两者撞在一起时叠加；calendar 标成 workday（调休上班）时不给周末加成。
--
-- 为什么奖励改成区间：站长要的是每天不一样。随机源只在服务端取一次，
-- 存进 daily_checkin.points 与积分流水，不重摇、预览只给区间。
--
-- 经济提示：1–999 均匀分布的期望是 500，而旧的固定值是 5。上线时
-- point_setting.checkin_min/max 就按 1/999 初始化；想收窄只改这两列，
-- 不需要改代码，也不需要回滚迁移。
--
-- checkin_reward 列保留不删：部署窗口里旧代码还在读它，删了会让那一分钟退回 5。

ALTER TABLE `point_setting` ADD COLUMN `checkin_min` INTEGER NOT NULL DEFAULT 1;
ALTER TABLE `point_setting` ADD COLUMN `checkin_max` INTEGER NOT NULL DEFAULT 999;
ALTER TABLE `point_setting` ADD COLUMN `bonus_saturday` INTEGER NOT NULL DEFAULT 0;
ALTER TABLE `point_setting` ADD COLUMN `bonus_sunday` INTEGER NOT NULL DEFAULT 0;
ALTER TABLE `point_setting` ADD COLUMN `bonus_holiday` INTEGER NOT NULL DEFAULT 0;

-- 发放明细：客服能解释「为什么这次是 523」。老行 base_points 为 NULL，合计仍看 points。
ALTER TABLE `daily_checkin` ADD COLUMN `base_points` INTEGER;
ALTER TABLE `daily_checkin` ADD COLUMN `weekend_bonus` INTEGER NOT NULL DEFAULT 0;
ALTER TABLE `daily_checkin` ADD COLUMN `holiday_bonus` INTEGER NOT NULL DEFAULT 0;
ALTER TABLE `daily_checkin` ADD COLUMN `calendar_label` TEXT;

CREATE TABLE IF NOT EXISTS `checkin_calendar` (
  `day` text PRIMARY KEY NOT NULL,
  `kind` text NOT NULL DEFAULT 'holiday',
  `label` text NOT NULL DEFAULT '',
  `bonus_override` INTEGER,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  CONSTRAINT `checkin_calendar_kind` CHECK (`kind` in ('holiday','workday'))
);
