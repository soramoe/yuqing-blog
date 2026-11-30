-- 限时开放注册
--
-- 背景：邀请制开启时，站长偶尔需要一段「免注册码」的窗口（比如发文章引流、
-- 朋友拉人进来看），窗口过后自动恢复为必须验码。
--
-- 只加一列：
--   open_registration_until  0 = 未开启；> 0 = 开放到这个时间戳（毫秒）。
--
-- 到期不需要定时任务：每次读取配置时拿它和当前时间比，过期即视为关闭，
-- 于是「关闭开放注册后仍然需要注册码」是自动生效的。
--
-- 注意：这一列有默认值 0，部署顺序反了（先部署代码后跑迁移）也不会出错，
-- src/lib/invite.ts 的 readInviteSetting 会退化查询旧字段，行为等同未开启。

ALTER TABLE `invite_setting`
  ADD COLUMN `open_registration_until` integer NOT NULL DEFAULT 0;
