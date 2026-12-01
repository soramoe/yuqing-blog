-- 互动小说彻底下线：用户内容表一起删，章节插画的任务 / 资产 / 积分流水也清掉。
--
-- 0058 只删了设置；这条把剩下的痕迹扫干净。
--
-- 关于积分流水：余额存在 point_account 上，删流水不改任何人的余额，只是历史里少掉
-- 「AI 图片生成」这几条。邀请 / 签到 / 后台发放的流水不动。
--
-- R2 对象 D1 管不到，三条 key 在这里列着，迁移后手工删：
--   ai/images/2026/10/ca30a1de-8b68-45c7-a910-50d4cded797e.png
--   ai/images/2026/10/18c05d8e-aa99-4c8a-9ecf-9e9ab7bc6918.jpg
--   ai/images/2026/10/87c3e602-c59c-479d-864c-8c49339fd3bc.jpg

DELETE FROM `image_asset`
WHERE `job_id` IN (
  'ca30a1de-8b68-45c7-a910-50d4cded797e',
  '18c05d8e-aa99-4c8a-9ecf-9e9ab7bc6918',
  '87c3e602-c59c-479d-864c-8c49339fd3bc',
  'b24d619b-4c7a-4415-b516-04e485a136a7'
);

DELETE FROM `image_job`
WHERE `id` IN (
  'ca30a1de-8b68-45c7-a910-50d4cded797e',
  '18c05d8e-aa99-4c8a-9ecf-9e9ab7bc6918',
  '87c3e602-c59c-479d-864c-8c49339fd3bc',
  'b24d619b-4c7a-4415-b516-04e485a136a7'
);

DELETE FROM `point_transaction`
WHERE `reference_id` IN (
  'image:job:96701453-605a-4635-8cb8-fda168378851',
  'image:refund:96701453-605a-4635-8cb8-fda168378851',
  'image:job:1b3a379c-04d9-4d95-a437-3e2244c0f62a',
  'image:refund:1b3a379c-04d9-4d95-a437-3e2244c0f62a',
  'image:job:e7d5d933-4111-4c55-b1d5-eecaed494345',
  'image:refund:e7d5d933-4111-4c55-b1d5-eecaed494345',
  'image:job:64022f1d-6b42-4875-969e-9a172d5352b6',
  'image:refund:64022f1d-6b42-4875-969e-9a172d5352b6'
);

DROP TABLE IF EXISTS `story_cloud_save`;
DROP TABLE IF EXISTS `story_publication`;
DROP TABLE IF EXISTS `story_tip`;
DROP TABLE IF EXISTS `story_trial_claim`;
DROP TABLE IF EXISTS `story_trial_ip_day`;
DROP TABLE IF EXISTS `story_trial_budget`;
DROP TABLE IF EXISTS `story_opening_history`;
