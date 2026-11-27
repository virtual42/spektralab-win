// messages.ts — the host's own English texts, in the interface language.
//
// The host (engine/host: lens_correction.cpp, image_io.cpp, input_formats.cpp,
// main.cpp) explains a refusal in English: a lens profile that did not match,
// a RAW the decoder cannot transform, a file that is not there. The
// interface shows these texts as they are, so a 简体中文 window carried
// English sentences in its rails, dialogs and status line. This table holds
// the texts people meet; anything else passes through unchanged, so an
// unknown host message is never hidden.

import i18next, { tl } from '../i18n';

// A Map, not an object: the host's text is looked up as it is, and a file
// named `constructor` or `toString` must not meet `Object.prototype`.
const EXACT = new Map<string, string>([
  ['Insufficient system commit budget for Vulkan allocation; retain preview and retry after freeing resources', 'Windows 可用提交内存不足。请释放内存后重试全尺寸渲染。'],
  ['Cannot back the Vulkan image in the temporary folder', '无法在 Windows 临时文件夹为大图分配空间。请检查可用磁盘空间后重试。'],
  ['Cannot map aligned pages for the Vulkan image', '无法为大图映射临时存储。请释放内存后重试。'],
  // lens_correction.cpp
  ['camera profile was not matched uniquely', '没有唯一匹配到相机配置文件'],
  ['lens profile was not matched uniquely', '没有唯一匹配到镜头配置文件'],
  ['camera, lens or focal-length metadata is missing', '缺少相机、镜头或焦距元数据'],
  ['image is too small for lens correction', '图像太小，无法进行镜头校正'],
  ['profile has no calibration at this focal length and aperture', '镜头配置文件在此焦距和光圈下没有校准数据'],
  ['lens database is not configured', '未配置镜头数据库'],
  ['bundled lens database cannot be loaded', '无法加载内置的镜头数据库'],
  ['camera colour matrix is singular; TCA correction is unavailable', '相机颜色矩阵不可逆，无法校正横向色差'],
  ['lens correction requires a three-colour RAW decode', '镜头校正需要三通道 RAW 解码'],
  ['lens profile returned an invalid automatic crop', '镜头配置文件返回了无效的自动裁切'],
  // image_io.cpp
  ['lens correction applies to RAW sources only', '镜头校正仅适用于 RAW 文件'],
  ['white balance at decode applies to RAW files only', '解码白平衡仅适用于 RAW 文件'],
  ['embedded_only thumbnails require a RAW file', '嵌入式缩略图需要 RAW 文件'],
  ['RAW thumbnail: no usable embedded preview', 'RAW 缩略图：没有可用的嵌入式预览'],
  ['RAW thumbnail: decode failed', 'RAW 缩略图：解码失败'],
  ['RAW compatible16: no supported three-channel camera-to-ProPhoto transform', 'RAW compatible16：没有可用的三通道相机到 ProPhoto 变换'],
  ['TIFF too large', 'TIFF 文件过大'],
  // input_formats.cpp
  ['HEIC invalid file size', 'HEIC 文件大小无效'],
  ['unsupported HEIC transfer function; HDR PQ/HLG input is not yet calibrated for this SDR workflow',
    '不支持的 HEIC 传递函数；HDR PQ/HLG 输入尚未针对此 SDR 工作流校准'],
  // main.cpp
  ['neutral pick: choose an unclipped patch away from deep shadows', '取样区含过曝或过暗像素。请再点一处亮度适中的中性灰。'],
  ['neutral pick: choose a neutral patch away from clipped highlights and deep shadows', '取样区过亮或过暗。请再点一处亮度适中的中性灰。'],
  ['neutral pick: invalid neutral chromaticity', '这个颜色无法作为中性参考。请再点一处灰色或未过曝的白色。'],
  ['neutral pick: this patch cannot be neutralised with this camera calibration', '此相机的校准范围无法还原这个颜色。请再点一处中性灰。'],
  ['neutral pick: selected colour is outside the supported RAW white-balance range', '取样颜色超出白平衡范围。请再点一处中性灰。'],
  ['neutral pick: this RAW has no invertible three-colour camera calibration', '此 RAW 缺少可用的三通道相机校准，无法吸取输入白平衡。'],
  ['neutral pick must lie inside the selected pair hole, away from its edge', '请在选中的半格内取样，避开片边。'],
  ['neutral picking requires a RAW source', '吸取中性灰需要 RAW 文件'],
  ['operation cancelled', '操作已取消'],
  ['cancelled before it started', '尚未开始就已取消'],
]);

/** Texts the host completes with a path or a detail; the detail is translated in turn. */
const PREFIX: readonly [string, string][] = [
  ['open: ', '打开照片：'],
  ['not found: ', '找不到文件：'],
  ['unrecognised file type: ', '无法识别的文件类型：'],
  ['destination exists: ', '目标文件已存在：'],
  ['cannot read half-frame pair: ', '无法读取半格拼接文件：'],
  ['the engine did not start: ', '引擎未能启动：'],
  ['lens correction: ', '镜头校正：'],
];

/** A host message in the interface language; unknown texts are returned as they are. */
export function hostMessage(text: string): string {
  if (i18next.language === 'en') return text;
  const exact = EXACT.get(text);
  if (exact !== undefined) return tl(exact);
  for (const [english, chinese] of PREFIX) {
    if (text.startsWith(english)) return tl(chinese) + hostMessage(text.slice(english.length));
  }
  return text;
}
