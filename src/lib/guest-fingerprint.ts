/**
 * 游客生图用的浏览器指纹（前端侧）。
 *
 * 说明：指纹天然可伪造，所以它只是「同一台设备换 IP」的辅助维度，
 * 服务端仍以 CF-Connecting-IP 为主，并叠加全站总量上限。
 * 这里采集的都是无需授权、不落库的公开特征，最后本地哈希成 64 位十六进制，
 * 原始值不会离开浏览器。
 */

const STORAGE_KEY = "yq-guest-fp";
const VALID = /^[a-f0-9]{16,64}$/;

const canvasSignature = () => {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 220;
    canvas.height = 40;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    ctx.textBaseline = "top";
    ctx.font = "14px Arial";
    ctx.fillStyle = "#f60";
    ctx.fillRect(0, 0, 80, 20);
    ctx.fillStyle = "#069";
    ctx.fillText("yuqing guest fp", 2, 6);
    return canvas.toDataURL().slice(-96);
  } catch {
    return "";
  }
};

const webglSignature = () => {
  try {
    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl") ||
      canvas.getContext("experimental-webgl")) as WebGLRenderingContext | null;
    if (!gl) return "";
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const vendor = String(gl.getParameter(gl.VENDOR) ?? "");
    const renderer = info
      ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) ?? "")
      : "";
    return `${vendor}/${renderer}`;
  } catch {
    return "";
  }
};

const sha256Hex = async (text: string) => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

const readCached = () => {
  try {
    const cached = localStorage.getItem(STORAGE_KEY);
    if (cached && VALID.test(cached)) return cached;
  } catch {
    // 隐私模式禁用 localStorage，继续现场计算
  }
  return "";
};

/**
 * 返回稳定的 64 位十六进制指纹；crypto.subtle 不可用时返回空串，
 * 由调用方提示「浏览器不支持」而不是发一个假指纹去骗配额。
 */
export async function getGuestFingerprint(): Promise<string> {
  const cached = readCached();
  if (cached) return cached;

  const nav = navigator as Navigator & { deviceMemory?: number };
  const parts = [
    nav.userAgent,
    nav.language,
    String(nav.hardwareConcurrency ?? 0),
    String(nav.deviceMemory ?? 0),
    `${screen.width}x${screen.height}x${screen.colorDepth}`,
    String(window.devicePixelRatio),
    String(new Date().getTimezoneOffset()),
    canvasSignature(),
    webglSignature(),
  ];

  try {
    const hash = await sha256Hex(parts.join("|"));
    try {
      localStorage.setItem(STORAGE_KEY, hash);
    } catch {
      // 存不下也无所谓，本次会话内仍可复用
    }
    return hash;
  } catch {
    return "";
  }
}
