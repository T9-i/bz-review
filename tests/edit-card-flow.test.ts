/**
 * 编辑卡片走创建卡片那条线（2026-12-05 新口径）。
 *
 * 卡加入之后就是独立卡，改卡一律走创建卡片那条线：
 * 创建面板改原文 → 选一种复习方式（当前方式预选）→ 确认题面 → 保存写回。
 *
 * 同一方式沿用原题面、不调 AI；换方式才生成。卡片级不再有独立的「重新生成」
 * 入口，换方式就在这条线里完成。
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
  it('管理器编辑打开创建面板，再由它进统一制卡流程', () => {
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

  it('编辑先落到方式页，当前方式预选；同一方式不生成，换方式才生成', () => {
    const wiz = read('src/review/card-wizard.ts');
    expect(wiz).toContain('edit?: CardWizardEdit');
    expect(wiz).toContain('generate(mode: WizardMode)');
    /* 编辑分支先落在 pick，不再直达确认页 */
    expect(wiz).toMatch(/this\.opts\.edit[\s\S]{0,500}this\.step = 'pick'/);
    /* 同一方式直接沿用草稿 */
    expect(wiz).toContain('this.mode === this.opts.edit.draft.mode && this.editDraftUsable()');
    expect(wiz).toContain('showEditDraft');
    /* 换方式才走生成 */
    expect(wiz).toContain('generateEdit');
    /* 编辑页不出「补题 / 重新生成」按钮 */
    expect(wiz).toMatch(/renderTools[\s\S]{0,200}if \(this\.opts\.edit\) return;/);
  });

  it('确认页能退回方式页，保存写回 mode', () => {
    const wiz = read('src/review/card-wizard.ts');
    expect(wiz).toMatch(/else if \(this\.opts\.edit\) \{[\s\S]{0,900}t\('wiz\.back'\)/);
    expect(wiz).toContain("t('wiz.editSave')");
    const index = read('src/review/index.ts');
    expect(index).toContain('mode: draft.mode');
  });

  it('编辑方式页不显示「以后都用这个方式」', () => {
    const wiz = read('src/review/card-wizard.ts');
    expect(wiz).toContain('if (this.opts.target || this.opts.edit) return;');
  });

  it('创建面板在编辑态锁死卡型，不沿用上次新建的卡型', () => {
    const src = read('src/review/create-card-ui.ts');
    expect(src).toContain("createKindOfCard(edit) ?? 'text'");
    expect(src).toContain('if (edit) modes.remove();');
    /* 编辑面板不再有 regen 意图，避免「重新生成」文案混进来 */
    expect(src).not.toContain("intent: 'regen'");
    expect(src).not.toContain('create.regenTextHint');
  });
});

describe('卡片级不再有独立的「重新生成」入口', () => {
  it('管理行菜单和详情抽屉都没有 regen', () => {
    const ui = read('src/review/ui.ts');
    expect(ui).not.toContain("act: 'regen'");
    expect(ui).not.toContain("t('mgr.regen')");
    const drawer = read('src/review/manager-interactions.ts');
    expect(drawer).not.toContain('onRegen');
    expect(drawer).not.toContain("t('drawer.regen')");
  });

  it('不再挂独立的重新生成确认窗', () => {
    expect(read('src/review/ui.ts')).not.toContain('regenerateWithConfirm');
    expect(read('src/review/ui.ts')).not.toContain('openRegenerateDialog');
  });
});
