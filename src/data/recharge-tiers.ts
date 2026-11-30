/**
 * 账户概览「充值」弹窗的档位配置。
 *
 * 站长只需要改这一个文件：
 *   - label：按钮上显示的文字（货币符号也在这里自定义，比如 $6 / 6元 / ¥6）
 *   - url：点击后打开的地址；留空字符串时该档位显示为「待配置」且不可点击
 *
 * 安全约束：只有 http:// 或 https:// 开头的链接才会被前端渲染成可点击链接。
 */

export interface RechargeTier {
  /** 按钮显示文字，可自定义 */
  label: string;
  /** 跳转链接，可自定义；留空则该档位不可点击 */
  url: string;
}

export const RECHARGE_TIERS: RechargeTier[] = [
  { label: "$6", url: "https://www.kufaka.com/item/wvarwt" },
  { label: "10元", url: "" },
  { label: "20元", url: "" },
  { label: "50元", url: "" },
  { label: "100元", url: "" },
  { label: "125元", url: "" },
];
