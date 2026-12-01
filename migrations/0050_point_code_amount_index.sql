-- 兑换码库按积分数分页查询。
--
-- 后台需要「选某个积分数 → 列出该积分数下的所有码」，并按使用状态筛选、分页。
-- 没有索引时每次翻页都是全表扫描 + 排序，生成过几批 9999 之后会明显变慢。
-- (amount, created_at DESC, id DESC) 同时覆盖按金额过滤、按时间倒序分页，
-- 也是积分数分组统计（GROUP BY amount）的可用索引。

CREATE INDEX IF NOT EXISTS `point_redemption_code_amount_created_idx`
  ON `point_redemption_code` (`amount`, `created_at` DESC, `id` DESC);
