// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { paraTextLength, textOffsetIn } from '../src/review/cloze-dom';

function para(html: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'bzrv-wiz-para';
  p.innerHTML = html;
  return p;
}

/** 空位里显示原文 + 右上角编号（编号不属于原文） */
const WITH_TWO_BLANKS =
  '借：<span class="bzrv-wiz-blank">应收账款<span class="bzrv-wiz-blank-no">1</span></span> 100<br>'
  + '贷：<span class="bzrv-wiz-blank">主营业务收入<span class="bzrv-wiz-blank-no">2</span></span> 80';

describe('挖空选区：空位编号不能计入原文下标（2026-12-03 整行漏字）', () => {
  it('段落长度不含编号', () => {
    const p = para(WITH_TWO_BLANKS);
    expect(paraTextLength(p)).toBe('借：应收账款 100贷：主营业务收入 80'.length);
  });

  it('终点在编号之后的文字节点上，偏移也不会多算', () => {
    const p = para(WITH_TWO_BLANKS);
    const tail = p.lastChild as Text;
    expect(textOffsetIn(p, tail, tail.data.length)).toBe('借：应收账款 100贷：主营业务收入 80'.length);
  });

  it('终点是段落末尾时，与段落长度一致', () => {
    const p = para(WITH_TWO_BLANKS);
    expect(textOffsetIn(p, p, p.childNodes.length)).toBe(paraTextLength(p));
  });

  it('终点落在编号里面时，按编号前的原文位置算', () => {
    const p = para(WITH_TWO_BLANKS);
    const badge = p.querySelector('.bzrv-wiz-blank-no')!.firstChild as Text;
    expect(textOffsetIn(p, badge, 1)).toBe('借：应收账款'.length);
  });
});
