/**
 * 库内媒体的扩展名（2026-12-02）
 *
 * 「创建面板选图 / 选音频」与「卡片管理器的媒体编辑器」是同一个问题：在一堆
 * vault 文件里认出能渲染的格式。以前两处各写一份正则，改一处容易漏另一处
 * （2026-12-02 就踩过：`test(f.extension)` 拿 "png" 去匹配 `\.png$`，两处
 * 候选列表都是空的）。这里做成单一来源。
 *
 * 只收复习界面真的能渲染的格式；Anki 导入的媒体格式另算（anki-media.ts）。
 */

/** 图片：复习时用 <img> 直接显示 */
export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

/** 音频：复习时用 <audio controls> 播放 */
export const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|aac|flac|webm)$/i;

/** 这个 vault 文件路径看起来是图片 / 音频吗 */
export function isImagePath(path: string): boolean {
  return IMAGE_EXT.test(String(path ?? ''));
}

export function isAudioPath(path: string): boolean {
  return AUDIO_EXT.test(String(path ?? ''));
}
