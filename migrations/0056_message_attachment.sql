-- 工单附件：一条留言可以带最多 4 张图，单张 ≤2MB。
--
-- 为什么不塞进 message.body：附件要能单独取、单独鉴权、单独删，
-- 塞进正文就得在渲染时切字符串，且没法按 id 控制可见性。
--
-- 字节存 R2 私有桶 MEDIA_PRIVATE_BUCKET，键 tickets/<threadId>/<attachmentId>.<ext>，
-- 这张表只记元数据。读取走 /api/messages/attachments/<id>，只放给发起人与站长。
-- 只收位图（png / jpeg / webp / gif / avif），按魔数判定，收 svg 会被当文档执行。
--
-- 级联：删 message 或 message_thread 时行跟着走；R2 对象目前没有硬删路径，
-- 将来真要删线程时先调 deleteAttachmentsOf() 清对象再删行。

CREATE TABLE IF NOT EXISTS `message_attachment` (
  `id` text PRIMARY KEY NOT NULL,
  `message_id` text NOT NULL,
  `thread_id` text NOT NULL,
  `object_key` text NOT NULL,
  `file_name` text NOT NULL,
  `mime` text NOT NULL,
  `size` integer NOT NULL,
  `created_at` integer NOT NULL,
  FOREIGN KEY (`message_id`) REFERENCES `message`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`thread_id`) REFERENCES `message_thread`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX IF NOT EXISTS `message_attachment_message_idx`
  ON `message_attachment` (`message_id`);

CREATE INDEX IF NOT EXISTS `message_attachment_thread_idx`
  ON `message_attachment` (`thread_id`);
