-- 密钥粒度控制：模型白名单、IP 白名单、额度查询开关
-- 均为 ADD COLUMN，SQLite 不支持 IF NOT EXISTS，只能执行一次。

ALTER TABLE `relay_api_key` ADD COLUMN `allowed_models` text NOT NULL DEFAULT '';
ALTER TABLE `relay_api_key` ADD COLUMN `ip_whitelist` text NOT NULL DEFAULT '';
ALTER TABLE `relay_api_key` ADD COLUMN `allow_quota_query` integer NOT NULL DEFAULT 0;
