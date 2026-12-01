import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, normalize, extname } from "node:path";

// 站点是全静态的，functions/ 由 Cloudflare Pages 单独编译。
// 本地用 `pnpm dev:api` 起 wrangler，这里把 /api 代理过去，
// 让 `astro dev` 下的登录和会话跟线上一致。
const API_ORIGIN = process.env.API_ORIGIN ?? "http://127.0.0.1:8788";

// astro dev 只服务 public/，构建产物（pagefind/、sitemap*.xml）不在其中，
// 线上却有。这里补一个只读中间件，从 dist/ 直接吐出这些文件。
const BUILD_ONLY_PREFIXES = ["/pagefind/", "/sitemap-"];
const MIME = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".wasm": "application/wasm",
  ".pf_fragment": "application/octet-stream",
  ".pf_index": "application/octet-stream",
  ".pf_meta": "application/octet-stream",
};

const serveDistAssets = () => ({
  name: "serve-dist-assets",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = (req.url ?? "").split("?")[0];
      if (!BUILD_ONLY_PREFIXES.some((p) => url.startsWith(p))) return next();

      // 防目录穿越：归一化后必须仍在 dist 内
      const safePath = normalize(url).replace(/^(\.\.[/\\])+/, "");
      const filePath = join(process.cwd(), "dist", safePath);
      if (!filePath.startsWith(join(process.cwd(), "dist"))) return next();
      if (!existsSync(filePath) || !statSync(filePath).isFile()) return next();

      res.setHeader(
        "Content-Type",
        MIME[extname(filePath)] ?? "application/octet-stream",
      );
      createReadStream(filePath).pipe(res);
    });
  },
});

// sitemap 只该放「希望被收录」的公开页。
// 后台、登录、账户、上传、互动小说阅读器这些页面本身就带 noindex，
// 再把它们写进 sitemap 会让爬虫反复抓到「已提交但禁止收录」的 URL，
// 既浪费抓取预算，也会被判定为站点质量信号不佳（百度尤其敏感）。
const SITEMAP_EXCLUDE = [
  /^\/admin(\/|$)/,
  /^\/api(\/|$)/,
  /^\/account(\/|$)/,
  /^\/login(\/|$)/,
  /^\/forgot-password(\/|$)/,
  /^\/my-images(\/|$)/,
  /^\/notifications(\/|$)/,
  /^\/messages(\/|$)/,
  /^\/points(\/|$)/,
  /^\/shop(\/|$)/,
  /^\/upload(\/|$)/,
  /^\/ai-image(\/|$)/,
  /^\/canvas(\/|$)/,
  /^\/relay(\/|$)/,
  /^\/stories\/(community|read)(\/|$)/,
  /^\/404(\/|$)/,
];

// 只挂着一篇文章的标签页，内容和那篇文章本身重复，属于典型薄页：
// 页面留着（人点得到），但标 noindex、也不写进 sitemap。
// 这层统计只能在构建配置里做（astro:content 在配置阶段拿不到），
// 所以直接读 content 目录的 frontmatter；本站 tags 只有 `tags: ["a", "b"]` 一种写法。
const tagPostCounts = new Map();
for (const file of readdirSync("src/content/blog")) {
  if (!/\.mdx?$/.test(file)) continue;
  const match = readFileSync(join("src/content/blog", file), "utf8").match(
    /^tags:\s*\[(.*?)\]/m,
  );
  if (!match) continue;
  for (const raw of match[1].split(",")) {
    const tag = raw.trim().replace(/^["']|["']$/g, "");
    if (tag) tagPostCounts.set(tag, (tagPostCounts.get(tag) ?? 0) + 1);
  }
}
const THIN_TAG_PATHS = new Set(
  [...tagPostCounts]
    .filter(([, count]) => count < 2)
    .map(([tag]) => `/tags/${encodeURIComponent(tag)}/`),
);

// 代码块主题跟随站点色板（夜航）。此前走 Shiki 默认 github-dark，
// 构建产物里写死内联 background-color:#24292e，样式表覆盖不掉。
// 代码块主题跟随站点明暗。双主题由 Shiki 输出 CSS 变量，
// 由 html[data-theme="dark"] 的样式切换，不依赖重建。
// 浅色代码配色以「在 #faf8f4 上每个 token 都 ≥4.5:1」为硬约束调出来的。
// 旧值（comment #6e7781 / punctuation #6b7280 / keyword #b45309）放在暖白底上
// 只有 3.86 / 4.11 / 4.26，注释和标点几乎糊成一片 —— 这是「代码看不清」的主因。
const shikiLight = {
  name: "yuqing-day",
  type: "light",
  colors: {
    // 必须与 --code-bg 一致（design-system.css），否则样式表与内联色打架
    "editor.background": "#faf8f4",
    "editor.foreground": "#1c1a17",
  },
  tokenColors: [
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "#5b6068", fontStyle: "italic" }, // 5.97
    },
    {
      scope: ["string", "constant.other.symbol"],
      settings: { foreground: "#0b6b63" }, // 6.00
    },
    {
      scope: ["constant.numeric", "constant.language"],
      settings: { foreground: "#8a3d0a" }, // 7.19
    },
    {
      scope: ["keyword", "storage.type", "storage.modifier"],
      settings: { foreground: "#a04a08" }, // 5.69
    },
    {
      scope: ["entity.name.function", "support.function"],
      settings: { foreground: "#1b3f9e" }, // 8.79
    },
    {
      scope: ["entity.name.type", "entity.name.class", "support.type"],
      settings: { foreground: "#7c2d12" }, // 8.83
    },
    {
      scope: ["variable", "variable.other", "meta.object-literal.key"],
      settings: { foreground: "#1c1a17" }, // 16.37
    },
    {
      scope: ["punctuation", "meta.brace"],
      settings: { foreground: "#5b6068" }, // 5.97 标点也要读得出来
    },
    {
      scope: ["entity.name.tag", "support.class.component"],
      settings: { foreground: "#a04a08" }, // 5.69
    },
    {
      scope: ["markup.heading", "markup.bold"],
      settings: { foreground: "#111315", fontStyle: "bold" },
    },
    { scope: ["markup.italic"], settings: { fontStyle: "italic" } },
    {
      scope: ["markup.inline.raw", "markup.fenced_code"],
      settings: { foreground: "#9a4408" }, // 6.18
    },
    { scope: ["invalid"], settings: { foreground: "#a81f16" } }, // 6.89
  ],
};

const shikiNight = {
  name: "yuqing-night",
  type: "dark",
  colors: {
    "editor.background": "#182027",
    "editor.foreground": "#e9e3d6",
  },
  tokenColors: [
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "#828c93", fontStyle: "italic" }, // 4.80（旧值 #6c767d 只有 3.55）
    },
    {
      scope: ["string", "constant.other.symbol"],
      settings: { foreground: "#8fbfae" },
    },
    {
      scope: ["constant.numeric", "constant.language"],
      settings: { foreground: "#d9a86c" },
    },
    {
      scope: ["keyword", "storage.type", "storage.modifier"],
      settings: { foreground: "#f7b0c4" }, // = --accent，on #182027 为 10.07
    },
    {
      scope: ["entity.name.function", "support.function"],
      settings: { foreground: "#d7c3a5" },
    },
    {
      scope: ["entity.name.type", "entity.name.class", "support.type"],
      settings: { foreground: "#e7c98f" },
    },
    {
      scope: ["variable", "variable.other", "meta.object-literal.key"],
      settings: { foreground: "#e9e3d6" },
    },
    {
      scope: ["punctuation", "meta.brace"],
      settings: { foreground: "#9aa3a8" },
    },
    {
      scope: ["entity.name.tag", "support.class.component"],
      settings: { foreground: "#f7b0c4" },
    },
    {
      scope: ["markup.heading", "markup.bold"],
      settings: { foreground: "#e9e3d6", fontStyle: "bold" },
    },
    {
      scope: ["markup.italic"],
      settings: { fontStyle: "italic" },
    },
    {
      scope: ["markup.inline.raw", "markup.fenced_code"],
      settings: { foreground: "#f7b0c4" },
    },
    {
      scope: ["invalid"],
      settings: { foreground: "#d4736a" },
    },
  ],
};

export default defineConfig({
  site: "https://xhz6.com",
  prefetch: {
    prefetchAll: true,
    defaultStrategy: "hover",
  },
  integrations: [
    mdx(),
    sitemap({
      filter: (page) => {
        const { pathname } = new URL(page);
        if (THIN_TAG_PATHS.has(pathname)) return false;
        return !SITEMAP_EXCLUDE.some((rule) => rule.test(pathname));
      },
    }),
  ],
  markdown: {
    shikiConfig: {
      themes: { light: shikiLight, dark: shikiNight },
    },
  },
  // 固定绑 IPv4。Astro 默认只监听 [::1]，而 Windows 上 127.0.0.1 是另一条栈，会连不上。
  server: {
    host: "127.0.0.1",
    port: 4321,
  },
  vite: {
    plugins: [tailwindcss(), serveDistAssets()],
    server: {
      proxy: {
        "/api": {
          target: API_ORIGIN,
          changeOrigin: false,
        },
      },
    },
  },
});
