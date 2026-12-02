/**
 * 制卡流程只有一套（2026-12-02 用户口径）。
 *
 * 以前「重新生成」另开一个确认窗（card-flow.ts），和创建卡片那套
 * （card-wizard.ts）是两套界面、两条流程。用户要求所有制卡 / 改卡都走创建
 * 那一套：划线 / 笔记卡直接四选一；创建面板做的卡回到创建面板按类型编辑。
 * 这里守「旧确认窗已退役、重新生成接回统一制卡流程」。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

describe('开卡前确认已删除（划线卡「开卡前先看一眼」）', () => {
  it('设置页划线卡组不再有「开卡前先看一眼」开关与 reviewCardConfirm 字段', () => {
    expect(read('src/review/settings-schema.ts')).not.toContain('开卡前先看一眼');
    expect(read('src/settings.ts')).not.toContain('reviewCardConfirm');
  });

  it('点开卡片不再走 confirmCardStart 二次确认', () => {
    const ui = read('src/review/ui.ts');
    expect(ui).not.toContain('confirmCardStart');
    expect(ui).not.toContain('confirmBeforeRound');
    expect(ui).not.toContain('needsCardConfirm');
  });
});

describe('重新生成接回统一制卡流程', () => {
  it('旧的独立确认窗已退役', () => {
    expect(existsSync(resolve(process.cwd(), 'src/review/card-flow.ts'))).toBe(false);
    expect(read('src/review/ui.ts')).not.toContain('confirmRegenerated');
    expect(read('src/review/mode-picker.ts')).not.toContain('pickModeModal');
  });

  it('划线 / 笔记卡进四选一，创建面板做的卡回创建面板', () => {
    const ui = read('src/review/ui.ts');
    expect(ui).toContain('openCardWizardForRegen');
    expect(ui).toContain('openCreateCardPanel');
    expect(ui).toContain('createKindOfCard');
    expect(read('src/review/index.ts')).toContain('export function openCardWizardForRegen');
  });

  it('管理页 s4 作为划线 / 笔记卡入口，且不复活旧确认窗', () => {
    expect(read('src/review/ui.ts')).toContain('openRegenerateDialog');
    expect(read('src/review/manager-dialogs.ts')).toContain('openRegenerateDialog');
    expect(existsSync(resolve(process.cwd(), 'src/review/card-flow.ts'))).toBe(false);
  });

  it('统一制卡流程能改原卡，不再只支持新增', () => {
    const wiz = read('src/review/card-wizard.ts');
    expect(wiz).toContain('target?: CardWizardTarget');
    expect(wiz).toContain('generateTarget');
    expect(wiz).toContain('wizardDraftToContent');
  });
});
