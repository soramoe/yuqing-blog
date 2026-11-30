-- 充值档位：从编译期配置文件（src/data/recharge-tiers.ts）迁入数据库
--
-- 背景：账户概览「充值」弹窗的 6 个档位原先写死在 TS 配置里，
-- 每次改文字/链接都要重新构建部署。本迁移把档位入库，
-- 后台 /admin/points/ 可视化编辑，保存即生效。
--
-- 表：recharge_tier
--   label      按钮显示文字（$6 / 10元 / ¥30 ……站长随意）
--   url        跳转链接（外部支付页）；空串 = 前端显示「待配置」不可点
--   sort_order 显示顺序（小在前）
--   active     启停（0 = 前端不显示）
--
-- 初始数据按旧配置文件导入，避免上线后弹窗变空。
-- 幂等：INSERT OR IGNORE，重复执行不产生重复行。

CREATE TABLE IF NOT EXISTS `recharge_tier` (
  `id` integer PRIMARY KEY AUTOINCREMENT,
  `label` text NOT NULL,
  `url` text NOT NULL DEFAULT '',
  `sort_order` integer NOT NULL DEFAULT 0,
  `active` integer NOT NULL DEFAULT 1,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);

-- 初始 6 档（与旧 src/data/recharge-tiers.ts 一一对应）
INSERT OR IGNORE INTO `recharge_tier` (`id`, `label`, `url`, `sort_order`, `active`, `created_at`, `updated_at`)
VALUES
  (1, '$6', 'https://www.kufaka.com/item/wvarwt', 1, 1, 0, 0),
  (2, '10元', '', 2, 1, 0, 0),
  (3, '20元', '', 3, 1, 0, 0),
  (4, '50元', '', 4, 1, 0, 0),
  (5, '100元', '', 5, 1, 0, 0),
  (6, '125元', '', 6, 1, 0, 0);
