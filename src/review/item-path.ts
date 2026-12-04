/* ============================================================
 * 复习条目 ↔ 笔记路径（2026-12-04）
 *
 * 统一流程之后，整篇笔记存在复习库里的钥匙是 `note:<path>`（选段是
 * `note:<path>:<from>:<to>`），不再是裸路径；旧数据与手动卡另有形态。
 * 「自动加入」所有按目录归属、改名跟随、删除确认都要先把钥匙还原成笔记路径，
 * 否则会把已经加入的笔记当成「还没加入」，或者改名后跟丢。
 * ========================================================== */
import type { ReviewItem } from './data';
import { NOTE_KEY_PREFIX } from './note-source';

/** 条目对应的笔记路径；不是笔记来源（手动卡 / 划线卡 / Reader 卡）返回 null */
export function notePathOfItem(item: Pick<ReviewItem, 'filePath'>): string | null {
  const key = String(item?.filePath ?? '');
  if (!key) return null;
  if (key.startsWith(NOTE_KEY_PREFIX)) {
    const rest = key.slice(NOTE_KEY_PREFIX.length);
    /* 选段钥匙尾部是 :from:to；整篇没有尾部。路径里不会有冒号（vault 相对路径）。 */
    const m = /^(.*):\d+:\d+$/.exec(rest);
    return m ? m[1] : rest;
  }
  /* 旧版整篇条目直接存真实路径；带其他来源前缀的一律不算笔记 */
  return key.includes(':') ? null : key;
}

/** 这个条目是否属于某篇笔记（整篇或它的任一选段） */
export function itemBelongsTo(item: Pick<ReviewItem, 'filePath'>, path: string): boolean {
  return notePathOfItem(item) === path;
}

/**
 * 笔记改名/移动：把条目钥匙改道到新路径，保留来源前缀与选段范围。
 * 不相关返回 null（调用方跳过）。
 */
export function renameItemKey(key: string, oldPath: string, newPath: string): string | null {
  if (!key || !oldPath || oldPath === newPath) return null;
  if (key === oldPath) return newPath;
  if (key.startsWith(NOTE_KEY_PREFIX)) {
    const rest = key.slice(NOTE_KEY_PREFIX.length);
    if (rest === oldPath) return `${NOTE_KEY_PREFIX}${newPath}`;
    if (rest.startsWith(`${oldPath}:`)) {
      return `${NOTE_KEY_PREFIX}${newPath}${rest.slice(oldPath.length)}`;
    }
  }
  return null;
}
