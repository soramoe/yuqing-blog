-- 邀请制注册 + UID 体系
--
-- 背景：本站原本没有注册页，注册 = 邮箱验证码首次登录自动建号，
-- GitHub 首次授权也会自动建号，等于零门槛。本迁移引入「注册码」作为
-- 唯一注册门槛，并给每个用户分配一个对外可见的 UID。
--
-- 四张表：
--   invite_setting    单行配置（开关、默认赠送积分、登录页文案）
--   invite_code       注册码本体
--   invite_redemption 谁用了哪个码（唯一约束同时充当防超发的锁）
--   user_profile      UID 与注册来源（与 better-auth 的 user 表解耦，
--                     避免改动 auth-schema 带来的迁移风险）
--
-- 注意：enabled 默认 0（关闭）。部署后需站长到 /admin/invite/ 手动开启，
-- 避免上线瞬间把所有新用户挡在门外。

CREATE TABLE IF NOT EXISTS `invite_setting` (
  `id` integer PRIMARY KEY CHECK (`id` = 1),
  `enabled` integer NOT NULL DEFAULT 0,
  `default_points` integer NOT NULL DEFAULT 0,
  `notice_title` text NOT NULL DEFAULT '',
  `notice_body` text NOT NULL DEFAULT '',
  `updated_at` integer NOT NULL DEFAULT 0,
  `updated_by` text NOT NULL DEFAULT ''
);

INSERT OR IGNORE INTO `invite_setting`
  (`id`, `enabled`, `default_points`, `notice_title`, `notice_body`, `updated_at`, `updated_by`)
VALUES (
  1,
  0,
  0,
  '本站目前是邀请注册',
  '为了控制服务器成本，新账号需要一枚注册码。可以找站长或在群里要一枚，验证通过后即可用邮箱或 GitHub 登录。',
  0,
  ''
);

CREATE TABLE IF NOT EXISTS `invite_code` (
  `id` text PRIMARY KEY,
  `code_key` text NOT NULL UNIQUE,
  `note` text NOT NULL DEFAULT '',
  `points` integer NOT NULL DEFAULT -1,
  `max_uses` integer NOT NULL DEFAULT 1,
  `used_count` integer NOT NULL DEFAULT 0,
  `active` integer NOT NULL DEFAULT 1,
  `owner_user_id` text,
  `expires_at` integer,
  `created_by` text NOT NULL DEFAULT '',
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);

CREATE INDEX IF NOT EXISTS `invite_code_created_idx`
  ON `invite_code` (`created_at` DESC);

CREATE INDEX IF NOT EXISTS `invite_code_owner_idx`
  ON `invite_code` (`owner_user_id`);

CREATE TABLE IF NOT EXISTS `invite_redemption` (
  `id` text PRIMARY KEY,
  `code_id` text NOT NULL,
  `user_id` text NOT NULL,
  `amount` integer NOT NULL DEFAULT 0,
  `channel` text NOT NULL DEFAULT 'email',
  `used_at` integer NOT NULL,
  UNIQUE (`code_id`, `user_id`)
);

CREATE INDEX IF NOT EXISTS `invite_redemption_user_idx`
  ON `invite_redemption` (`user_id`);

CREATE INDEX IF NOT EXISTS `invite_redemption_used_idx`
  ON `invite_redemption` (`used_at` DESC);

CREATE TABLE IF NOT EXISTS `user_profile` (
  `user_id` text PRIMARY KEY,
  `uid` integer NOT NULL UNIQUE,
  `invite_code_id` text,
  `channel` text NOT NULL DEFAULT '',
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);

CREATE INDEX IF NOT EXISTS `user_profile_uid_idx`
  ON `user_profile` (`uid`);
