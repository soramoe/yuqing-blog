/**
 * 标注重绘的提示词模板。
 *
 * 当前阶段不做真蒙版：客户端把「原图 + 红色矩形/文字标注」合成一张图，
 * 作为 init_image 发给支持图生图的模型（目前是火山方舟 Seedream）。
 * 模板负责明确「标注只用于定位、不要画进结果」和「保留主图其余内容」。
 */

export const EDIT_ANNOTATION_TEXT_MAX = 1500;

export function buildAnnotationEditPrompt(input: {
  request: string;
  annotationTexts: string[];
}): string {
  const request = input.request.trim();
  const texts = input.annotationTexts
    .map((text) => text.trim())
    .filter(Boolean)
    .slice(0, 16);

  return [
    "执行局部图片编辑，不要重新创作一张不同风格的图片。",
    "输入图 1 是主要目标图，画面上叠加的红色矩形框、画笔痕迹或文字只是给模型看的定位标注，不要把这些标注画进结果。",
    "严格保留主图的画风、人物身份、脸部、姿势、构图、背景、光影、配色和宽高比例。",
    request ? `用户修改要求：${request}` : "用户没有补充文字要求，以标注区域为准。",
    texts.length
      ? `必须逐条执行的文字标注：${texts
          .map((text, index) => `${index + 1}. ${text}`)
          .join(" ")}`
      : "",
    "只修改被标注或明确要求的区域，其他区域保持原始内容，不要增加原文没有的主体。",
    "输出一张与主图同画风、同构图的干净成图，不要输出对比图、说明文字、箭头、边框或编辑器界面。",
  ]
    .filter(Boolean)
    .join("\n");
}

/** 英文模板：GPT 图像系英文优先，避免「英文框」覆盖掉模板 */
export function buildAnnotationEditPromptEn(input: {
  request: string;
  annotationTexts: string[];
}): string {
  const request = input.request.trim();
  const texts = input.annotationTexts
    .map((text) => text.trim())
    .filter(Boolean)
    .slice(0, 16);

  return [
    "Perform a local image edit. Do not redraw a different style of image.",
    "Input image 1 is the main target. The red rectangles, brush strokes and text on it are annotations for locating the edit; do not draw them into the result.",
    "Strictly preserve the main image's style, character identity, face, pose, composition, background, lighting, palette and aspect ratio.",
    request
      ? `User request: ${request}`
      : "The user gave no extra text; use the annotated regions as the request.",
    texts.length
      ? `Apply these annotation texts in order: ${texts
          .map((text, index) => `${index + 1}. ${text}`)
          .join(" ")}`
      : "",
    "Only change the annotated or explicitly requested regions; keep everything else unchanged and do not add new subjects.",
    "Output one clean image in the same style and composition. No comparison image, captions, arrows, borders or editor UI.",
  ]
    .filter(Boolean)
    .join("\n");
}
