-- 绘图广场升级 + 标注重绘溯源。
--
-- image_recipe 从「用户分享的配方」扩展为广场内容表：
--   source=user     用户从自己的生图上分享
--   source=curated  站内精选提示词（无效果图，image_key 为空串）
-- 精选行的 user_id 统一挂系统用户 guest-image，作者名放 author_name。
--
-- 能力元数据用于「用这个提示词创作」时的路由与提示，
-- tested_provider 指向 image_provider（无外键，供应商改名/删除不影响内容）：
--   needs_reference / needs_mask / max_reference_count  提示需要什么输入
--   prompt_style  natural_language | keywords | mixed
--   model_hint    给用户看的原始适用模型（仅参考）
--   tested_provider / tested_model  实际跑通过的模型
--
-- 分类（category）为固定用途枚举，前端常量与此保持一致：
--   portrait | scene | layout | product | sheet | style | other

ALTER TABLE image_recipe ADD COLUMN source TEXT NOT NULL DEFAULT 'user';
ALTER TABLE image_recipe ADD COLUMN category TEXT NOT NULL DEFAULT 'other';
ALTER TABLE image_recipe ADD COLUMN author_name TEXT NOT NULL DEFAULT '';
ALTER TABLE image_recipe ADD COLUMN prompt_style TEXT NOT NULL DEFAULT 'natural_language';
ALTER TABLE image_recipe ADD COLUMN needs_reference INTEGER NOT NULL DEFAULT 0;
ALTER TABLE image_recipe ADD COLUMN needs_mask INTEGER NOT NULL DEFAULT 0;
ALTER TABLE image_recipe ADD COLUMN supports_negative INTEGER NOT NULL DEFAULT 0;
ALTER TABLE image_recipe ADD COLUMN max_reference_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE image_recipe ADD COLUMN model_hint TEXT NOT NULL DEFAULT '';
ALTER TABLE image_recipe ADD COLUMN tested_provider TEXT;
ALTER TABLE image_recipe ADD COLUMN tested_model TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS image_recipe_source_category_idx
  ON image_recipe (status, source, category, created_at DESC);
CREATE INDEX IF NOT EXISTS image_recipe_model_idx
  ON image_recipe (status, tested_provider);

-- 生图任务记录编辑来源，便于历史与配方溯源
ALTER TABLE image_job ADD COLUMN source_job_id TEXT;
ALTER TABLE image_job ADD COLUMN edit_mode TEXT;
ALTER TABLE image_job ADD COLUMN annotation_text TEXT;
ALTER TABLE image_job ADD COLUMN composed_prompt TEXT;
CREATE INDEX IF NOT EXISTS idx_image_job_source_job
  ON image_job(source_job_id);

-- ---------------------------------------------------------------------------
-- 精选提示词（source=curated）。无效果图，image_key=''，卡片显示分类占位。
-- 初始 40 条，覆盖各分类；比例取合法值，质量统一 standard。
-- ---------------------------------------------------------------------------
INSERT OR IGNORE INTO image_recipe
  (id, user_id, job_id, title, description, prompt, english_prompt,
   negative_prompt, provider_id, provider_name, model, quality, aspect_ratio,
   image_key, image_content_type, width, height, status, use_count,
   created_at, updated_at, source, category, author_name, prompt_style,
   needs_reference, needs_mask, supports_negative, max_reference_count,
   model_hint, tested_provider, tested_model)
VALUES
  ('curated-001','guest-image',NULL,'雨夜霓虹人像','85mm 浅景深，背光与雨滴高光，适合做封面主视觉。',
   '雨夜街头，年轻东亚女性侧身回望，湿发贴着额角，霓虹招牌的琥珀与青色反光落在脸上，85mm 镜头浅景深，背景车灯化成雨滴光斑，电影感侧逆光，肤色真实，细节清晰。',
   NULL,'','ark-seedream','火山方舟','',  'standard','4:5','','image/png',0,0,'published',0,1796100000000,1796100000000,'curated','portrait','渔情精选','natural_language',1,0,0,1,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-002','guest-image',NULL,'窗边晨光侧脸','柔和窗光、低对比，适合人物氛围图。',
   '清晨窗边的女性侧脸，薄纱窗帘透进柔光，桌面有一杯还冒热气的咖啡，浅木色室内，低饱和暖调，35mm 纪实视角，皮肤保留细微质感，安静克制。',
   NULL,'','ark-seedream','火山方舟','',  'standard','3:4','','image/png',0,0,'published',0,1796100001000,1796100001000,'curated','portrait','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-003','guest-image',NULL,'复古胶片写真','颗粒、轻微过曝与暖偏色，八九十年代相册感。',
   '复古胶片质感的半身人像，女孩穿宽松白衬衫坐在旧沙发上，闪光灯直打，轻微过曝，明显颗粒与暖偏色，像九十年代家庭相册，构图随意，真实不做作。',
   NULL,'','ark-seedream','火山方舟','',  'standard','1:1','','image/png',0,0,'published',0,1796100002000,1796100002000,'curated','portrait','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-004','guest-image',NULL,'动漫角色半身立绘','干净线稿、赛璐璐上色，适合角色展示。',
   '原创动漫角色半身立绘，银灰短发、琥珀色眼睛，穿深色机能外套与高领内搭，赛璐璐平涂上色，干净线稿，轻微逆光轮廓，纯色浅灰背景，正面略侧，表情冷静。',
   NULL,'','glm-image','智谱 GLM','',  'standard','3:4','','image/png',0,0,'published',0,1796100003000,1796100003000,'curated','portrait','渔情精选','natural_language',0,0,0,0,'GLM-Image','glm-image','glm-image'),
  ('curated-005','guest-image',NULL,'老人手部特写','皱纹与手作痕迹，适合叙事配图。',
   '老人双手特写，正在编一只竹篮，指节粗大、皮肤有深皱纹与老年斑，指甲缝里有竹屑，暖色窗光从右侧进来，背景是虚化的木工台，纪实摄影，细节锐利。',
   NULL,'','ark-seedream','火山方舟','',  'standard','4:3','','image/png',0,0,'published',0,1796100004000,1796100004000,'curated','portrait','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-006','guest-image',NULL,'汉服少女庭院','庭院景深与衣料层次，适合国风主题。',
   '穿月白交领汉服的少女站在雨后庭院，回廊木柱与芭蕉叶做前景虚化，衣料有细密暗纹，发间一支素银簪，柔阴天光线，克制的青灰调，35mm 视角，气质清冷。',
   NULL,'','ark-seedream','火山方舟','',  'standard','9:16','','image/png',0,0,'published',0,1796100005000,1796100005000,'curated','portrait','渔情精选','natural_language',1,0,0,1,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-007','guest-image',NULL,'商务肖像','干净背景、均匀布光，适合主页头像。',
   '简洁商务肖像，中年男性正视镜头，深灰西装白衬衫，短焦段轻微压缩，三点均匀布光，深灰渐变背景，表情自然可信，肩部以上构图，分辨率干净。',
   NULL,'','glm-image','智谱 GLM','',  'standard','1:1','','image/png',0,0,'published',0,1796100006000,1796100006000,'curated','portrait','渔情精选','natural_language',0,0,0,0,'GLM-Image','glm-image','glm-image'),

  ('curated-008','guest-image',NULL,'深夜便利店街角','湿地面反光与冷白灯，都市夜归感。',
   '凌晨两点的街角便利店，冷白灯管与自动门内的货架，湿沥青地反光，远处一辆出租车驶过留下红尾灯，空气有薄雾，广角略低机位，写实摄影，颗粒轻微。',
   NULL,'','ark-seedream','火山方舟','',  'standard','16:9','','image/png',0,0,'published',0,1796100007000,1796100007000,'curated','scene','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-009','guest-image',NULL,'雾中森林木屋','冷雾层次与暖窗光，适合悬疑氛围。',
   '浓雾中的针叶林，一座小木屋只亮着厨房的暖黄灯，屋顶积雪，门前一串脚印，冷蓝灰环境与室内暖光形成对比，50mm 视角，安静、略带悬疑。',
   NULL,'','ark-seedream','火山方舟','',  'standard','16:9','','image/png',0,0,'published',0,1796100008000,1796100008000,'curated','scene','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-010','guest-image',NULL,'海边灯塔黄昏','长焦压缩与晚霞色阶，适合治愈系配图。',
   '黄昏的海边岬角，一座白色旧灯塔，海面有细碎浪花，天空从橙过渡到紫，长焦压缩让灯塔与落日贴近，暖调低对比，风感真实，胶片色。',
   NULL,'','ark-seedream','火山方舟','',  'standard','21:9','','image/png',0,0,'published',0,1796100009000,1796100009000,'curated','scene','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-011','guest-image',NULL,'赛博朋克天桥','雨、霓虹与巨大广告牌，都市科幻。',
   '赛博朋克都市的过街天桥，雨幕中巨幅全息广告牌泛着洋红与青色，行人撑透明伞，天桥金属结构与电缆细节清晰，广角仰视，冷调高反差，电影级体积光。',
   NULL,'','ark-seedream','火山方舟','',  'standard','16:9','','image/png',0,0,'published',0,1796100010000,1796100010000,'curated','scene','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-012','guest-image',NULL,'雪山星空营地','银河与帐篷暖光，适合户外主题。',
   '海拔四千米的雪山谷地，夜色清澈，银河横跨天空，一顶帐篷透出暖橙光，周围是雪脊与黑色岩壁，超广角，长曝光星点，冷蓝与暖橙对比，安静壮阔。',
   NULL,'','ark-seedream','火山方舟','',  'standard','16:9','','image/png',0,0,'published',0,1796100011000,1796100011000,'curated','scene','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-013','guest-image',NULL,'江南雨巷','青石板、白墙与伞，湿润的国风街景。',
   '江南梅雨季的窄巷，青石板积水映着白墙与木窗，一把油纸伞从巷子深处走来，檐角落雨，苔痕明显，阴天柔光，青灰低饱和，35mm 平视，安静。',
   NULL,'','ark-seedream','火山方舟','',  'standard','3:4','','image/png',0,0,'published',0,1796100012000,1796100012000,'curated','scene','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-014','guest-image',NULL,'废弃工厂日落','斜阳穿梁与灰尘光柱，废墟氛围。',
   '废弃机械厂房内部，锈蚀钢梁与破碎天窗，夕阳斜穿进来形成清晰光柱，空气里的灰尘可见，地面散落零件与枯草，广角，暖橙与冷灰对比，写实高细节。',
   NULL,'','ark-seedream','火山方舟','',  'standard','4:3','','image/png',0,0,'published',0,1796100013000,1796100013000,'curated','scene','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),

  ('curated-015','guest-image',NULL,'极简产品海报','大面积留白与单行大字，适合品牌上新。',
   '极简产品海报版式，米白纸张背景，中央偏下摆一只磨砂玻璃瓶，顶部大面积留白，左上角一行细黑体标题，右下角小号参数文字，柔和顶光与长投影，克制的暖灰调。',
   NULL,'','ark-seedream','火山方舟','',  'standard','4:5','','image/png',0,0,'published',0,1796100014000,1796100014000,'curated','layout','渔情精选','natural_language',0,0,0,0,'Seedream / GPT Image','ark-seedream','doubao-seedream'),
  ('curated-016','guest-image',NULL,'杂志封面排版','大图压字与栏目结构，适合专题封面。',
   '时尚杂志封面版式，人物半身占据画面右侧，左侧竖排大号衬线标题，顶部刊名与期号，底部三行小字栏目，纸张有细微纹理，印刷网点，红黑双色强调，版式紧凑。',
   NULL,'','ark-seedream','火山方舟','',  'standard','3:4','','image/png',0,0,'published',0,1796100015000,1796100015000,'curated','layout','渔情精选','natural_language',1,0,0,1,'Seedream / GPT Image','ark-seedream','doubao-seedream'),
  ('curated-017','guest-image',NULL,'电影海报','上下字幕区与中心主视觉，戏剧光。',
   '悬疑电影海报版式，画面中央是被雨夜车灯照亮的人物剪影，上方一段小字宣传语，下方主标题大字与演职员表，青黑主色，单一暖色强调，颗粒与暗角，构图稳定。',
   NULL,'','ark-seedream','火山方舟','',  'standard','9:16','','image/png',0,0,'published',0,1796100016000,1796100016000,'curated','layout','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-018','guest-image',NULL,'展览信息海报','网格与信息层级，理性排版。',
   '当代艺术展信息海报，黑白网格为骨架，左上大号展名，中部三栏时间地点与参展艺术家，右下角一枚红色圆形标记，大量留白，无衬线字体，瑞士风格，印刷质感。',
   NULL,'','glm-image','智谱 GLM','',  'standard','4:5','','image/png',0,0,'published',0,1796100017000,1796100017000,'curated','layout','渔情精选','natural_language',0,0,0,0,'GLM-Image / GPT Image','glm-image','glm-image'),
  ('curated-019','guest-image',NULL,'社媒九宫格','统一色调与节奏变化，适合系列发布。',
   '同一主题的社交媒体九宫格版式，3×3 等分，统一米色与墨绿配色，中心格放特写，四周格交替放材质、局部与留白，每格构图不同但节奏一致，干净平面设计。',
   NULL,'','ark-seedream','火山方舟','',  'standard','1:1','','image/png',0,0,'published',0,1796100018000,1796100018000,'curated','layout','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-020','guest-image',NULL,'复古唱片封面','方寸构图与做旧印刷，音乐氛围。',
   '七十年代黑胶唱片封面，正方形构图，抽象色块与颗粒纹理，中央小号手写体专辑名，边缘有套印偏移与纸张磨损，棕橙与墨绿，复古印刷质感。',
   NULL,'','ark-seedream','火山方舟','',  'standard','1:1','','image/png',0,0,'published',0,1796100019000,1796100019000,'curated','layout','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),

  ('curated-021','guest-image',NULL,'香水瓶石材台面','硬光与石材纹理，轻奢产品图。',
   '磨砂玻璃香水瓶立在粗糙灰岩台面上，后方一块同色石板，硬质侧光打出清晰边缘与长投影，背景是深灰渐变，瓶身有细微水珠，微距，商业产品摄影。',
   NULL,'','ark-seedream','火山方舟','',  'standard','4:5','','image/png',0,0,'published',0,1796100020000,1796100020000,'curated','product','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-022','guest-image',NULL,'咖啡俯拍','木桌与手冲器具，生活方式图。',
   '俯拍木桌上的手冲咖啡，白瓷杯、滤杯与电子秤按对角线摆放，旁边一本摊开的书，晨光从左上方斜入，浅景深，暖木色，安静的日常。',
   NULL,'','ark-seedream','火山方舟','',  'standard','1:1','','image/png',0,0,'published',0,1796100021000,1796100021000,'curated','product','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-023','guest-image',NULL,'耳机悬浮暗背景','轮廓光与金属细节，科技产品图。',
   '黑色头戴耳机悬浮在深灰背景中，左右两侧青色与橙色轮廓光勾边，金属转轴与耳罩织物纹理清晰，底部有柔和反射，棚拍，高反差，科技感。',
   NULL,'','ark-seedream','火山方舟','',  'standard','16:9','','image/png',0,0,'published',0,1796100022000,1796100022000,'curated','product','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-024','guest-image',NULL,'运动鞋动态尘土','低机位与扬尘，运动广告感。',
   '低机位拍摄一双跑鞋踩在红色跑道，鞋底带起细尘，动态瞬间，黄昏侧逆光，鞋面织纹与鞋带细节清晰，浅景深，背景虚化的看台，力量感构图。',
   NULL,'','ark-seedream','火山方舟','',  'standard','16:9','','image/png',0,0,'published',0,1796100023000,1796100023000,'curated','product','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-025','guest-image',NULL,'护肤瓶水波','清透水感与折射，适合夏日主题。',
   '透明护肤精华瓶半浸在浅水中，水面有环形波纹与折射，背景是淡青色渐变，顶部柔光，瓶身标签干净，微距，清爽通透。',
   NULL,'','ark-seedream','火山方舟','',  'standard','4:5','','image/png',0,0,'published',0,1796100024000,1796100024000,'curated','product','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-026','guest-image',NULL,'手表金属特写','拉丝金属与冷光，精密质感。',
   '不锈钢机械表放在深色绒布上，表圈拉丝纹与表盘指针微距清晰，冷白侧光，蓝钢秒针一点颜色，浅景深，暗调，精准克制的商业摄影。',
   NULL,'','ark-seedream','火山方舟','',  'standard','1:1','','image/png',0,0,'published',0,1796100025000,1796100025000,'curated','product','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),

  ('curated-027','guest-image',NULL,'角色三视图','正侧背三格与一致服装，设定稿。',
   '角色设定三视图，同一角色正面、侧面、背面并列站立，灰底无背景，身高比例标注线，服装与配件在每个角度保持一致，干净线稿加平涂，工程设定稿风格。',
   NULL,'','ark-seedream','火山方舟','',  'standard','16:9','','image/png',0,0,'published',0,1796100026000,1796100026000,'curated','sheet','渔情精选','natural_language',1,0,0,1,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-028','guest-image',NULL,'服装设定稿','面料与结构拆解，服装设计图。',
   '服装设计设定稿，一件深绿工装外套的正面与背面结构图，标注口袋、拉链与肩线，旁边附面料小样与色卡，铅笔线稿加淡彩，白纸背景，专业服装图。',
   NULL,'','glm-image','智谱 GLM','',  'standard','16:9','','image/png',0,0,'published',0,1796100027000,1796100027000,'curated','sheet','渔情精选','natural_language',0,0,0,0,'GLM-Image','glm-image','glm-image'),
  ('curated-029','guest-image',NULL,'机械设定分解','爆炸图与编号，科幻设定板。',
   '科幻机械臂设定分解图，主图与拆解零件并列，零件带编号引出线，金属与线缆材质区分明确，灰蓝工业底色，干净线条加硬表面阴影，设定集页面。',
   NULL,'','ark-seedream','火山方舟','',  'standard','4:3','','image/png',0,0,'published',0,1796100028000,1796100028000,'curated','sheet','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-030','guest-image',NULL,'场景概念设定','俯视平面与立面，场景规划图。',
   '小镇码头场景概念设定，上方俯视布局图标注栈桥、仓库与船位，下方同角度立面气氛图，潮汐线与材质说明，蓝灰主色加暖色灯点，概念设计稿。',
   NULL,'','ark-seedream','火山方舟','',  'standard','16:9','','image/png',0,0,'published',0,1796100029000,1796100029000,'curated','sheet','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-031','guest-image',NULL,'道具设定板','多角度与材质标注，游戏道具。',
   '游戏道具设定板，一只旧黄铜罗盘的多角度展示，表盘刻度和磨损凹槽清晰，旁边附材质说明与尺寸标尺，深棕背景，硬表面渲染加线框，设定集排版。',
   NULL,'','ark-seedream','火山方舟','',  'standard','4:3','','image/png',0,0,'published',0,1796100030000,1796100030000,'curated','sheet','渔情精选','natural_language',0,0,0,0,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-032','guest-image',NULL,'表情差分表','同一角色多表情网格，立绘配套。',
   '同一动漫角色的表情差分表，3×3 网格，九种不同表情与轻微头部角度变化，发型服装完全一致，干净线稿与平涂，纯色背景，角色设定配套图。',
   NULL,'','glm-image','智谱 GLM','',  'standard','1:1','','image/png',0,0,'published',0,1796100031000,1796100031000,'curated','sheet','渔情精选','natural_language',1,0,0,1,'GLM-Image','glm-image','glm-image'),

  ('curated-033','guest-image',NULL,'水墨转绘','保留构图，转成写意水墨。',
   '保持原图构图与主体位置，转绘成写意水墨：宣纸纤维底，浓淡墨块概括形体，少量留白，边缘有飞白，去掉照片细节，纸本水墨质感。',
   NULL,'','ark-seedream','火山方舟','',  'standard','4:5','','image/png',0,0,'published',0,1796100032000,1796100032000,'curated','style','渔情精选','natural_language',1,0,0,1,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-034','guest-image',NULL,'浮世绘转绘','平面色块与波纹，江户版画风。',
   '保持原图主体与构图，转成浮世绘版画：平涂色块、粗黑轮廓、靛蓝与赭红限色，背景加装饰性海浪纹，纸张有套印误差，江户木版画质感。',
   NULL,'','ark-seedream','火山方舟','',  'standard','4:5','','image/png',0,0,'published',0,1796100033000,1796100033000,'curated','style','渔情精选','natural_language',1,0,0,1,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-035','guest-image',NULL,'黏土定格风','橡皮泥体积与棚拍布光，定格动画感。',
   '保持原图构图，转成黏土定格动画质感：所有形体变成橡皮泥捏制，表面有指痕与细微裂纹，圆形布景与微缩道具，棚拍柔光，浅景深，暖色。',
   NULL,'','ark-seedream','火山方舟','',  'standard','1:1','','image/png',0,0,'published',0,1796100034000,1796100034000,'curated','style','渔情精选','natural_language',1,0,0,1,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-036','guest-image',NULL,'像素风转绘','限色像素与抖动，复古游戏画面。',
   '保持原图构图，转成十六位像素风：限定 24 色调色板，硬边像素块，抖动过渡，去掉抗锯齿，复古游戏截图质感，比例不变。',
   NULL,'','glm-image','智谱 GLM','',  'standard','1:1','','image/png',0,0,'published',0,1796100035000,1796100035000,'curated','style','渔情精选','natural_language',1,0,0,1,'GLM-Image','glm-image','glm-image'),
  ('curated-037','guest-image',NULL,'复古版画转绘','粗刻线与双色套印，木刻海报感。',
   '保持原图主体，转成木刻版画：粗犷刻线、黑白高反差，单一朱红套印，纸张有压痕与油墨不均，边缘留白，手工版画质感。',
   NULL,'','ark-seedream','火山方舟','',  'standard','3:4','','image/png',0,0,'published',0,1796100036000,1796100036000,'curated','style','渔情精选','natural_language',1,0,0,1,'Seedream','ark-seedream','doubao-seedream'),

  ('curated-038','guest-image',NULL,'构图修正','主体偏移与重心不稳时用来重排。',
   '保持画面内容不变，重新组织构图：主体移到三分线交点，前景与背景拉开层次，压低地平线，四周留出呼吸空间，透视与比例校正，画面稳定。',
   NULL,'','ark-seedream','火山方舟','',  'standard','auto','','image/png',0,0,'published',0,1796100037000,1796100037000,'curated','other','渔情精选','natural_language',1,0,0,1,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-039','guest-image',NULL,'光影氛围强化','只改光，不动主体与构图。',
   '保持主体、构图和颜色不变，只重做光照：加入明确单侧光源与柔和衰减，暗部保留细节，空气中有轻微体积光，提高层次与氛围，不增加新物件。',
   NULL,'','ark-seedream','火山方舟','',  'standard','auto','','image/png',0,0,'published',0,1796100038000,1796100038000,'curated','other','渔情精选','natural_language',1,0,0,1,'Seedream','ark-seedream','doubao-seedream'),
  ('curated-040','guest-image',NULL,'背景扩展','左右补景，适配更宽比例。',
   '保持主体与光线方向不变，向左右自然扩展背景，补齐环境与地面延续，接缝处透视与色温一致，扩展区域不加新主体，适合改成更宽的横幅。',
   NULL,'','ark-seedream','火山方舟','',  'standard','21:9','','image/png',0,0,'published',0,1796100039000,1796100039000,'curated','other','渔情精选','natural_language',1,0,0,1,'Seedream','ark-seedream','doubao-seedream');
