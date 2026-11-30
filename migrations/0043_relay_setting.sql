-- 大模型 AI 总开关：关闭后用户不能新建密钥，/v1 调用统一返回 503。
-- 单行配置表（id 固定 1），读写都走 src/lib/relay.ts 的 readRelaySetting()。

CREATE TABLE IF NOT EXISTS `relay_setting` (
  `id` integer PRIMARY KEY CHECK (`id` = 1),
  `enabled` integer NOT NULL DEFAULT 1,
  `notice` text NOT NULL DEFAULT '功能暂未开启，请留意公告。',
  `updated_at` integer NOT NULL DEFAULT 0,
  `updated_by` text NOT NULL DEFAULT ''
);

INSERT OR IGNORE INTO `relay_setting` (`id`, `enabled`, `notice`, `updated_at`, `updated_by`)
VALUES (1, 1, '功能暂未开启，请留意公告。', 0, '');
