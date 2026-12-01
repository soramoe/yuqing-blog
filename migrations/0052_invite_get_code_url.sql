-- 登录页「获取注册码」按钮
--
-- 背景：邀请制开启时，访客在登录页看到「请输入注册码」，但没地方拿码。
-- 现在在验证框下方加一个按钮，跳到站长指定的页面（发码群公告、活动页等）。
--
-- 只加一列：
--   get_code_url  空串 = 不显示按钮；非空 = 按钮的跳转地址。
--                 只接受 http(s) 绝对地址或站内 / 开头路径，
--                 写入与读取都过 normalizeGetCodeUrl()（src/lib/invite.ts）。
--
-- 注意：这一列有默认值 ''，部署顺序反了（先部署代码后跑迁移）也不会出错，
-- src/lib/invite.ts 的 readInviteSetting 会退化查询旧字段，行为等同「没有按钮」。

ALTER TABLE `invite_setting`
  ADD COLUMN `get_code_url` text NOT NULL DEFAULT '';
