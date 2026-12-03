/**
 * Anki 选文件口径（2026-12-03）。
 *
 * 先按后缀分流，后缀不靠谱时再看内容（ZIP 头 / Anki 文本表头）。
 * .csv / .tsv 是通用表格，不属于这条入口；accept 放宽 MIME 只为让
 * Android 文件选择器能看见 .apkg，选完仍按后缀复核。
 */
import { describe, expect, it } from 'vitest';
import { ANKI_ACCEPT, ankiPickKind, looksLikeAnkiText, looksLikeZip, sniffAnkiPick } from '../src/review/anki-file';

describe('ankiPickKind：按后缀决定怎么读', () => {
  it('两种整包都给 package', () => {
    expect(ankiPickKind('deck.apkg')).toBe('package');
    expect(ankiPickKind('deck.colpkg')).toBe('package');
    expect(ankiPickKind('DECK.APKG')).toBe('package');
  });

  it('.txt 给 text，其它一律 unsupported', () => {
    expect(ankiPickKind('notes.txt')).toBe('text');
    expect(ankiPickKind('notes.csv')).toBe('unsupported');
    expect(ankiPickKind('notes.tsv')).toBe('unsupported');
    expect(ankiPickKind('archive.zip')).toBe('unsupported');
    expect(ankiPickKind('no-extension')).toBe('unsupported');
    expect(ankiPickKind('')).toBe('unsupported');
  });
});

describe('ANKI_ACCEPT：故意不过滤，避免 .apkg 被对话框藏起来', () => {
  it('accept 为空串（Windows 会丢掉不认识的扩展名）', () => {
    /* 2026-12-03 用户实测：目录里明明有 .apkg，系统文件框里却看不到。
       原因在 accept 过滤器，不在文件本身。空串 = 不过滤，选完按后缀复核。 */
    expect(ANKI_ACCEPT).toBe('');
  });
});

describe('sniffAnkiPick：后缀不靠谱时看内容', () => {
  const zipHead = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  const textBytes = new TextEncoder().encode('\uFEFF#separator:tab\n#html:true\nfront\tback\n');

  it('ZIP 内容即使叫 .zip / .apkg.zip 也按整包读', () => {
    expect(looksLikeZip(zipHead)).toBe(true);
    expect(sniffAnkiPick('deck.zip', zipHead)).toBe('package');
    expect(sniffAnkiPick('deck.apkg.zip', zipHead)).toBe('package');
  });

  it('文本内容带 Anki 表头就按纯文本读', () => {
    expect(looksLikeAnkiText(new TextDecoder().decode(textBytes))).toBe(true);
    expect(sniffAnkiPick('notes', textBytes)).toBe('text');
  });

  it('普通图片和空文件仍然是 unsupported', () => {
    expect(looksLikeZip(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(false);
    expect(sniffAnkiPick('photo.jpg', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('unsupported');
    expect(sniffAnkiPick('empty', new Uint8Array())).toBe('unsupported');
  });
});
