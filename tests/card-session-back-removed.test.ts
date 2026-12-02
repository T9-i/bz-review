import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * 复习过程中的「回到原文」按钮：2026-12-02 按用户要求全部撤掉，
 * 所有复习方式共用同一段底部操作区，所以这里钉三处——会话源码、样式、文案——
 * 不许再把入口悄悄加回来。卡片上的出处与跳转数据仍原样保留，不在这条测试里。
 */
const session = readFileSync(new URL('../src/review/card-session.ts', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/review/styles.css', import.meta.url), 'utf8');
const zh = readFileSync(new URL('../src/i18n/zh.ts', import.meta.url), 'utf8');
const en = readFileSync(new URL('../src/i18n/en.ts', import.meta.url), 'utf8');

describe('回到原文按钮 · 已从复习会话撤掉', () => {
  it('会话源码不再渲染、也不再接线按钮', () => {
    expect(session).not.toContain('bzrv-cs-back');
    expect(session).not.toContain('data-act="back"');
    expect(session).not.toContain('backButtonHtml');
    expect(session).not.toContain('private back(');
  });

  it('样式表不再留按钮样式', () => {
    expect(css).not.toContain('.bzrv-cs-back');
  });

  it('中英文文案不再留按钮标签', () => {
    expect(zh).not.toContain("'cs.back'");
    expect(en).not.toContain("'cs.back'");
  });
});
