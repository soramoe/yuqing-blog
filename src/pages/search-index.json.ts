import type { APIRoute } from "astro";
import {
  formatDate,
  getPostPublishedAt,
  getPublishedPosts,
  getReadingTime,
} from "../lib/blog";

// 搜索岛用的静态索引。Pagefind 对中文按字切词（「小说」会命中所有含「小」的页面），
// 而且会把作者署名、相关阅读、评论一起编进正文；这里只导出文章自己的文本，
// 由前端按「整词子串 + 字段权重」匹配，中文和英文同一套规则。
function toPlainText(markdown: string) {
  return markdown
    .replace(/```[\w-]*\n?/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/^#{1,6}\s+/gm, " ")
    .replace(/^>\s?/gm, " ")
    .replace(/^\s*[-+*]\s+/gm, " ")
    .replace(/^\s*\d+\.\s+/gm, " ")
    .replace(/[*_~`]/g, "")
    .replace(/^-{3,}$/gm, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export const prerender = true;

// 站内固定入口也进索引：搜「小说」「画布」时先给页面，不必先命中一篇相关文章。
const PAGES = [
  {
    title: "AI 绘图",
    description: "打开生图工作台，用提示词出图。",
    tags: ["AI", "绘图", "生图", "出图", "图片"],
    url: "/ai-image/",
  },
  {
    title: "AI 绘图广场",
    description: "别人调好的提示词与参数，点开就能拿来创作。",
    tags: ["绘图", "广场", "配方", "提示词"],
    url: "/recipes/",
  },
  {
    title: "无限画布",
    description: "铺图、标注、导出的画布工具。",
    tags: ["绘图", "画布", "标注"],
    url: "/canvas/",
  },
  {
    title: "互动小说",
    description: "创建或阅读 AI 互动小说。",
    tags: ["小说", "互动", "故事"],
    url: "/stories/",
  },
  {
    title: "大模型 AI",
    description: "OpenAI 兼容接口与价目表。",
    tags: ["大模型", "接口", "API", "令牌"],
    url: "/relay/",
  },
  {
    title: "图库",
    description: "浏览站内公开图库。",
    tags: ["图片", "图库", "画廊"],
    url: "/gallery/",
  },
  {
    title: "工具",
    description: "站内小工具合集。",
    tags: ["工具", "软件"],
    url: "/tools/",
  },
  {
    title: "游戏",
    description: "页内小游戏。",
    tags: ["游戏", "贪吃蛇"],
    url: "/games/",
  },
  {
    title: "额度",
    description: "各家模型与云服务的额度信息。",
    tags: ["额度", "优惠", "价格"],
    url: "/deals/",
  },
  {
    title: "兑换",
    description: "用积分兑换站内物品。",
    tags: ["兑换", "积分", "商城"],
    url: "/shop/",
  },
];

export const GET: APIRoute = async () => {
  const posts = await getPublishedPosts();
  const items = [
    ...PAGES.map((page) => ({
      ...page,
      kind: "page",
      category: "站内页面",
      date: "",
      readingTime: 0,
      body: "",
    })),
    ...posts.map((post) => ({
      title: post.data.title,
      description: post.data.description,
      category: post.data.category,
      tags: post.data.tags,
      url: `/blog/${post.id}/`,
      date: formatDate(getPostPublishedAt(post)),
      readingTime: getReadingTime(post.body),
      body: toPlainText(post.body ?? ""),
      kind: "post",
    })),
  ];

  return new Response(JSON.stringify(items), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
};
