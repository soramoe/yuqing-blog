-- 每日签到积分配置
--
-- 背景：签到奖励原来是 src/lib/points.ts 里的常量 CHECKIN_REWARD = 5，
-- 改一次要动代码 + 重新部署。这里把它挪成后台可改的单行配置，
-- 放在「积分管理」页的「每日签到」面板里。
--
-- 只加一张表：
--   checkin_reward  每次签到发放的积分，0 = 签到但不发积分
--
-- 注意：表不存在时 readPointsSetting() 会回退到默认值 5，
-- 所以部署顺序反了（先上代码后跑迁移）也不会让签到报错。
-- 只影响「之后」的签到，历史 daily_checkin.points 与积分流水不会被改写。

CREATE TABLE IF NOT EXISTS `point_setting` (
  `id` integer PRIMARY KEY CHECK (`id` = 1),
  `checkin_reward` integer NOT NULL DEFAULT 5,
  `updated_by_user_id` text,
  `updated_at` integer NOT NULL DEFAULT 0,
  CONSTRAINT `point_setting_checkin_reward_range`
    CHECK (`checkin_reward` BETWEEN 0 AND 100000)
);
--> statement-breakpoint
INSERT OR IGNORE INTO `point_setting` (`id`, `checkin_reward`, `updated_at`)
VALUES (1, 5, 0);
