-- AI 配方分享：把一次成功的生图沉淀成「提示词 + 效果图」的可复用配方。
--
-- 背景：/ai-image/ 生成的图默认是私有的（image_job.permission = private，
-- 对象落在 MEDIA_PRIVATE_BUCKET）。配方要让所有人能看、能被别人拿来继续创作，
-- 所以分享时会把原图复制一份到公开桶 ai/recipes/ 下，由配方自己的
-- /api/ai-image/recipes/<id>/image 端点提供。原任务保持私有，互不影响：
-- 用户在「我的生图历史」里删除原图，已发布的配方仍然可用。
--
-- 提示词、英文提示词、比例、清晰度、模型都存快照，不依赖 job 行还在。
-- job_id 仅供溯源，任务被删时置空。
--
-- 状态：published 公开；hidden 预留（站长隐藏）；deleted 预留物理删除前的软删。
-- 同一个 job 只能有一条有效配方（部分唯一索引），删除后可重新分享。

CREATE TABLE IF NOT EXISTS `image_recipe` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `job_id` text,
  `title` text NOT NULL,
  `description` text NOT NULL DEFAULT '',
  `prompt` text NOT NULL,
  `english_prompt` text,
  `negative_prompt` text NOT NULL DEFAULT '',
  `provider_id` text,
  `provider_name` text NOT NULL DEFAULT '',
  `model` text NOT NULL DEFAULT '',
  `quality` text NOT NULL DEFAULT 'standard',
  `aspect_ratio` text NOT NULL DEFAULT '1:1',
  `image_key` text NOT NULL,
  `image_content_type` text NOT NULL DEFAULT 'image/png',
  `width` integer NOT NULL DEFAULT 0,
  `height` integer NOT NULL DEFAULT 0,
  `status` text NOT NULL DEFAULT 'published',
  `use_count` integer NOT NULL DEFAULT 0,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`job_id`) REFERENCES `image_job`(`id`) ON UPDATE no action ON DELETE set null,
  CONSTRAINT `image_recipe_status_valid` CHECK (`status` in ('published', 'hidden', 'deleted')),
  CONSTRAINT `image_recipe_quality_valid` CHECK (`quality` in ('standard', 'hd'))
);

-- 一张图只能分享一次；deleted 行不占位，方便删了再发
CREATE UNIQUE INDEX IF NOT EXISTS `image_recipe_job_unique`
  ON `image_recipe` (`job_id`)
  WHERE `job_id` IS NOT NULL AND `status` != 'deleted';

CREATE INDEX IF NOT EXISTS `image_recipe_public_idx`
  ON `image_recipe` (`status`, `created_at` DESC);

CREATE INDEX IF NOT EXISTS `image_recipe_hot_idx`
  ON `image_recipe` (`status`, `use_count` DESC, `created_at` DESC);

CREATE INDEX IF NOT EXISTS `image_recipe_user_idx`
  ON `image_recipe` (`user_id`, `created_at` DESC);
