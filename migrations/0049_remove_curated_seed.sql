-- 撤下首批「渔情精选」种子提示词。
--
-- 0048 为了演示广场结构写入 40 条精选；站长复核后决定暂不内置内容，
-- 这里统一清空，避免新环境/重放迁移时又出现。
-- 只删 source='curated'，用户分享的配方不受影响。表结构与分类枚举保留，
-- 以后要重新上架精选内容，直接写 source='curated' 的新行即可。

DELETE FROM image_recipe WHERE source = 'curated';
