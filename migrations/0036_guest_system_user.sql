-- 游客生图的系统账号。
-- image_job.user_id 有外键指向 user(id)，游客任务不能使用「guest:xxx」这类虚拟 ID
-- （实测报 FOREIGN KEY constraint failed），因此统一挂在一个不可登录的系统账号下。
-- 该账号没有 account 记录（无密码、无第三方绑定），不存在登录路径。
INSERT OR IGNORE INTO user (id, name, email, email_verified, created_at, updated_at)
VALUES (
  'guest-image',
  '游客',
  'guest-image@internal.invalid',
  1,
  CAST(unixepoch('subsecond') * 1000 AS INTEGER),
  CAST(unixepoch('subsecond') * 1000 AS INTEGER)
);
