import { describe, expect, it } from 'vitest';
import {
  auditText,
  clipTitle,
  draftToInput,
  markWizardStates,
  modeNeedsAI,
  plainHeadOf,
  presetModeNote,
  WIZARD_MODES,
  wizardDraftForEdit,
  wizardDraftOf,
  wizardDraftToContent,
} from '../src/review/card-wizard-model';
import type { WizardDraft } from '../src/review/card-wizard-model';

function base(mode: WizardDraft['mode'], extra: Partial<WizardDraft> = {}): WizardDraft {
  return {
    key: 'k1',
    bookTitle: '围城',
    chapterTitle: '第一章',
    text: '婚姻像一座城。',
    mode,
    front: '',
    title: '',
    questions: [],
    cloze: null,
    ...extra,
  };
}

describe('WIZARD_MODES：统一制卡只有这四种', () => {
  it('顺序与界面一致：全文回忆 / 抽认卡 / 做题 / 挖空', () => {
    expect([...WIZARD_MODES]).toEqual(['plain', 'flashcard', 'quiz', 'cloze']);
  });

  it('只有全文回忆不用 AI', () => {
    expect(modeNeedsAI('plain')).toBe(false);
    expect(modeNeedsAI('flashcard')).toBe(true);
    expect(modeNeedsAI('quiz')).toBe(true);
    expect(modeNeedsAI('cloze')).toBe(true);
  });
});

describe('draftToInput：确认后的草稿 → Review 入库载荷', () => {
  it('全文回忆只交原文', () => {
    const p = draftToInput(base('plain'));
    expect(p.mode).toBe('plain');
    expect(p.qa).toBeUndefined();
    expect(p.cloze).toBeUndefined();
    expect(p.questions).toBeUndefined();
  });

  it('抽认卡：正面问句进 qa，背面是原文', () => {
    const p = draftToInput(base('flashcard', { front: '婚姻被比作什么？' }));
    expect(p.qa).toEqual({ q: '婚姻被比作什么？', a: '婚姻像一座城。' });
  });

  it('做题卡：题目转成 Review 的 q/options/correct 形状，并带列表标题', () => {
    const p = draftToInput(base('quiz', {
      title: '围城比喻',
      questions: [{
        question: '婚姻像什么？',
        options: ['城', '船', '网', '山'],
        correctIndices: [0],
        explain: '原文如此',
      }],
    }));
    expect(p.questions).toEqual([
      { q: '婚姻像什么？', options: ['城', '船', '网', '山'], correct: [0], explain: '原文如此' },
    ]);
    expect(p.displayTitle).toBe('围城比喻');
  });

  it('挖空卡：交挖空文本与答案，列表标题用去掉空位的文字', () => {
    const p = draftToInput(base('cloze', {
      cloze: { text: '婚姻像{{1}}城。', blanks: ['一座'] },
    }));
    /* manual=true：这是用户确认过的题面，后台补内容不许覆盖（2026-12-03） */
    expect(p.cloze).toEqual({ text: '婚姻像{{1}}城。', blanks: ['一座'], manual: true });
    expect(p.displayTitle).toBe('婚姻像城。');
  });

  it('出处的可选字段只在有的时候带上', () => {
    const p = draftToInput(base('plain', {
      comment: '想法',
      backlink: 'obsidian://x',
      sourceNote: { path: 'a.md', from: 1, to: 5 },
    }));
    expect(p.comment).toBe('想法');
    expect(p.backlink).toBe('obsidian://x');
    expect(p.sourceNote).toEqual({ path: 'a.md', from: 1, to: 5 });
  });
});

describe('markWizardStates：确认题面时先标出「已在计划 / 超出上限」', () => {
  it('已在计划优先，其余按剩余额度分新增与超额', () => {
    const states = markWizardStates(['a', 'b', 'c'], new Set(['a']), 1);
    expect(states).toEqual(['exists', 'new', 'over']);
  });

  it('额度无限时全部算新增', () => {
    expect(markWizardStates(['a', 'b'], new Set(), Infinity)).toEqual(['new', 'new']);
  });
});

describe('clipTitle：列表短标题', () => {
  it('去掉换行与多余空白', () => {
    expect(clipTitle('  第一行\n第二行  ')).toBe('第一行 第二行');
  });

  it('超长截断并加省略号', () => {
    expect(clipTitle('啊'.repeat(50), 10)).toBe('啊'.repeat(10) + '…');
  });
});

describe('批量审核进度（2026-11-21 增强）', () => {
  it('没看完时给「共 N 张 · 已看过 M 张」', () => {
    expect(auditText(5, 2)).toBe('共 5 张 · 已看过 2 张');
  });

  it('全看过时说「都看过了」，越界按边界夹住', () => {
    expect(auditText(3, 3)).toBe('共 3 张 · 都看过了');
    expect(auditText(3, 9)).toBe('共 3 张 · 都看过了');
    expect(auditText(0, 0)).toBe('共 0 张 · 都看过了');
  });
});

describe('预设方式的说明（2026-11-21 增强）', () => {
  it('单张：说清为什么没出现「选方式」那一屏', () => {
    const s = presetModeNote('抽认卡', 1);
    expect(s).toContain('所以跳过了选方式这一屏');
    expect(s).toContain('改回「每次问我」');
  });

  it('批量：说清这一批都是设置里那个方式生成的', () => {
    const s = presetModeNote('抽认卡', 4);
    expect(s).toContain('这批 4 张都按设置里「新卡默认方式」的「抽认卡」生成');
  });
});

describe('plainHeadOf：兜底问句取哪一行（2026-11-21 真机发现）', () => {
  it('跳过 Markdown 标题行，取第一段正文', () => {
    const text = '# 围城 · 读书笔记\n\n## 划线摘录\n\n> 婚姻是一座围城，城外的人想进去，城里的人想出来。';
    expect(plainHeadOf(text)).toBe('婚姻是一座围城，城外的人想进去，城里的人想出来。');
  });

  it('去掉引用符与列表符号', () => {
    expect(plainHeadOf('- 第一条要点\n- 第二条')).toBe('第一条要点');
    expect(plainHeadOf('1. 下雨了')).toBe('下雨了');
  });

  it('整篇只有标题行时回退成去掉井号的原文', () => {
    expect(plainHeadOf('# 甲')).toBe('甲');
  });
});

describe('重新生成用的草稿转换', () => {
  const src = { key: 'pin:1', bookTitle: '书名', text: '光速约每秒 30 万公里', comment: '我的批注' };

  it('flashcard：AI 出了问句就用，没出就用原文头部兜底', () => {
    expect(wizardDraftOf(src, 'flashcard', { mode: 'flashcard' }).front).toBe('光速约每秒 30 万公里');
    expect(wizardDraftOf(src, 'flashcard', {
      mode: 'flashcard',
      qa: { q: '光速多快？', a: '每秒 30 万公里', at: 0 },
    }).front).toBe('光速多快？');
  });

  it('quiz：逐题保留，标题取第一题题干', () => {
    const d = wizardDraftOf(src, 'quiz', {
      mode: 'quiz',
      questions: [
        { question: '甲乙', options: ['A', 'B'], correctIndices: [0] },
        { question: '丁', options: ['C', 'D'], correctIndices: [1] },
      ],
    });
    expect(d.questions.map((x) => x.question)).toEqual(['甲乙', '丁']);
    expect(d.title).toBe('甲乙');
  });

  it('cloze：挖空文本与答案原样保留', () => {
    const d = wizardDraftOf(src, 'cloze', {
      mode: 'cloze',
      cloze: { text: '光速约 {{1}}', blanks: ['30 万公里'], at: 0 },
    });
    expect(d.cloze?.text).toBe('光速约 {{1}}');
    expect(d.cloze?.blanks).toEqual(['30 万公里']);
  });

  it('写回内容时按方式落到对应字段', () => {
    const flash = wizardDraftOf(src, 'flashcard', { mode: 'flashcard', qa: { q: '问', a: '答', at: 0 } });
    expect(wizardDraftToContent({ ...flash, front: '新问' })).toMatchObject({
      mode: 'flashcard',
      qa: { q: '新问', a: '光速约每秒 30 万公里' },
    });
    const cloze = wizardDraftOf(src, 'cloze', { mode: 'cloze' });
    expect(wizardDraftToContent(cloze).mode).toBe('cloze');
  });
});

describe('wizardDraftForEdit：编辑只摆卡上现成的内容', () => {
  const src = { key: 'k1', bookTitle: '物理', text: '光速约每秒 30 万公里' };

  it('抽认卡没有问句就留空，不拿原文头一句顶替', () => {
    const d = wizardDraftForEdit(src, 'flashcard', { mode: 'flashcard' });
    expect(d.front).toBe('');
  });

  it('抽认卡有问句就原样带出来', () => {
    const d = wizardDraftForEdit(src, 'flashcard', {
      mode: 'flashcard',
      qa: { q: '光速多快？', a: '30 万公里每秒', at: 0 },
    });
    expect(d.front).toBe('光速多快？');
    expect(d.text).toBe('光速约每秒 30 万公里');
  });

  it('挖空保留原空位，不现场重挖', () => {
    const d = wizardDraftForEdit(src, 'cloze', {
      mode: 'cloze',
      cloze: { text: '光速约每秒 {{1}}', blanks: ['30 万公里'], at: 0 },
    });
    expect(d.cloze?.blanks).toEqual(['30 万公里']);
  });

  it('做题卡带出原题库', () => {
    const d = wizardDraftForEdit(src, 'quiz', {
      mode: 'quiz',
      questions: [{ question: '光速？', options: ['A', 'B'], correctIndices: [0] }],
    });
    expect(d.questions).toHaveLength(1);
    expect(d.title).toBe('光速？');
  });
});
