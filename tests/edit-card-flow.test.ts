/**
 * 编辑卡片只有一条线（2026-12-04 用户口径）。
 *
 * 卡加入之后就是独立卡，出处只记位置；改卡一律走创建卡片那条线：
 * 创建面板改原文 → 下一步 → 确认题面 → 保存写回。
 *
 * 编辑与「重新生成」必须分开：
 *   · 编辑不选方式、不调 AI、不出候选；
 *   · 四选一属于重新生成，编辑页出现它就等于偷偷换了一张卡。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

describe('旧的「编辑这张卡」弹窗已退役', () => {
  it('两个文本框的 card-edit 不再存在', () => {
    expect(existsSync(resolve(process.cwd(), 'src/review/card-edit.ts'))).toBe(false);
    expect(read('src/review/ui.ts')).not.toContain('openCardEditor');
    expect(read('src/review/card-session.ts')).not.toContain('openCardEditor');
  });

  it('复习会话里那条没有按钮的 edit 监听也清掉了', () => {
    expect(read('src/review/card-session.ts')).not.toContain('data-act="edit"');
  });
});

describe('编辑走创建卡片那条线', () => {
  it('管理器编辑打开创建面板，再由它进确认题面', () => {
    const ui = read('src/review/ui.ts');
    expect(ui).toContain('openCreateCardPanel');
    expect(ui).toContain('openCardWizardForEdit');
    expect(ui).toContain('editManagerCard');
  });

  it('编辑入口存在，且草稿来自卡上现成内容', () => {
    const index = read('src/review/index.ts');
    expect(index).toContain('export async function openCardWizardForEdit');
    expect(index).toContain('wizardDraftForEdit');
    expect(index).toContain('remapClozeToText');
  });

  it('编辑态从确认题面开始，不走四选一', () => {
    const wiz = read('src/review/card-wizard.ts');
    expect(wiz).toContain('edit?: CardWizardEdit');
    /* 编辑分支直接落在 edit 这一屏 */
    expect(wiz).toMatch(/this\.opts\.edit[\s\S]{0,400}this\.step = 'edit'/);
    /* 编辑页不出「重新生成 / 补题」按钮 */
    expect(wiz).toMatch(/renderTools[\s\S]{0,200}if \(this\.opts\.edit\) return;/);
  });

  it('创建面板在编辑态锁死卡型，不沿用上次新建的卡型', () => {
    expect(read('src/review/create-card-ui.ts')).toContain("createKindOfCard(edit) ?? 'text'");
  });
});

describe('重新生成与编辑共用面板但文案不互串', () => {
  it('重新生成明确走 regen 意图', () => {
    const ui = read('src/review/ui.ts');
    expect(ui).toMatch(/openCreateCardPanel\(this\.app,[\s\S]{0,600}intent: 'regen'/);
  });

  it('regen 不显示「我的想法」输入框，提示指向重新生成', () => {
    const src = read('src/review/create-card-ui.ts');
    expect(src).toMatch(/if \(edit && !regen\)/);
    expect(src).toContain("create.regenTextHint");
    expect(src).toContain("create.regenKeep");
  });
});
