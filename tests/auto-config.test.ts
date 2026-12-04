import { describe, expect, it } from 'vitest';
import {
  addExclusionsToConfig,
  addFolderToConfig,
  autoCounter,
  clearOrphanExclusionsFromConfig,
  dropOutOfScopeExclusions,
  effectivePolicy,
  folderOfPath,
  isExcluded,
  legacyFieldsOf,
  migrateAutoSettings,
  monthAddedOf,
  normalizeAutoConfig,
  readAutoConfig,
  recordFolderAdds,
  removeExclusionFromConfig,
  removeFolderFromConfig,
  renameExclusionInConfig,
  renameFolderInConfig,
  setFolderPausedInConfig,
  setFolderPolicyInConfig,
  type AutoConfig,
} from '../src/review/auto/auto-config';
import { autoSummaryText, exclusionGroups, folderSubtitle, policyLabel } from '../src/review/auto/auto-format';

const NOW = Date.UTC(2026, 11, 4, 10, 0, 0); // 2026-12-04

function base(): AutoConfig {
  return normalizeAutoConfig({
    policy: 'ask',
    folders: [
      { id: 'f1', path: '01-学习', addedAt: 1, policy: 'inherit' },
      { id: 'f2', path: '01-学习/子目录', addedAt: 2, policy: 'auto' },
      { id: 'f3', path: '02-项目', addedAt: 3, policy: 'notify' },
    ],
    excluded: [],
  });
}

describe('自动加入 · 配置归一与归属', () => {
  it('旧数据迁移：目录数组 + 全局排除按最深目录拆开', () => {
    const cfg = readAutoConfig({
      reviewWatchedFolders: ['01-学习', '01-学习/子目录'],
      reviewExcludedNotes: ['01-学习/a.md', '01-学习/子目录/b.md', '99-不存在/c.md'],
    });
    expect(cfg.folders.map((f) => f.path)).toEqual(['01-学习', '01-学习/子目录']);
    expect(cfg.policy).toBe('ask');
    const a = cfg.excluded.find((e) => e.path === '01-学习/a.md');
    const b = cfg.excluded.find((e) => e.path === '01-学习/子目录/b.md');
    const c = cfg.excluded.find((e) => e.path === '99-不存在/c.md');
    expect(a?.folderId).toBe(cfg.folders[0].id);
    expect(b?.folderId).toBe(cfg.folders[1].id); // 最深优先
    expect(c?.folderId).toBeNull(); // 找不到归属 → 未归类
  });

  it('迁移只做一次：新字段齐全后不再改写', () => {
    const s: Record<string, unknown> = { reviewWatchedFolders: ['a'] };
    expect(migrateAutoSettings(s)).toBe(true);
    expect(s.reviewAutoVersion).toBe(2);
    expect(Array.isArray(s.reviewAutoFolders)).toBe(true);
    expect(migrateAutoSettings(s)).toBe(false);
  });

  it('默认值合并陷阱：新数组为空、旧数组有值、版本 0 时仍读旧数据', () => {
    /* 升级用户走 Object.assign(DEFAULT_SETTINGS, data)，旧 data 会凭空多出
       reviewAutoFolders: []；若只看「新数组存在」就会把监控目录全丢掉。 */
    const merged = {
      reviewAutoVersion: 0,
      reviewAutoFolders: [],
      reviewAutoPolicy: 'ask',
      reviewAutoExcluded: [],
      reviewWatchedFolders: ['旧目录'],
      reviewExcludedNotes: ['旧目录/x.md'],
    };
    const cfg = readAutoConfig(merged);
    expect(cfg.folders.map((f) => f.path)).toEqual(['旧目录']);
    expect(cfg.excluded[0].path).toBe('旧目录/x.md');
    expect(migrateAutoSettings(merged)).toBe(true);
    expect(merged.reviewAutoFolders).toHaveLength(1);
    expect(readAutoConfig(merged).folders[0].path).toBe('旧目录');
  });

  it('版本 2 时只认新字段，不被旧镜像干扰', () => {
    const cfg = readAutoConfig({
      reviewAutoVersion: 2,
      reviewAutoFolders: [],
      reviewAutoPolicy: 'notify',
      reviewAutoExcluded: [],
      reviewWatchedFolders: ['旧镜像'],
    });
    expect(cfg.folders).toHaveLength(0);
    expect(cfg.policy).toBe('notify');
  });

  it('路径归属取最深前缀，根目录不参战', () => {
    const cfg = base();
    expect(folderOfPath(cfg, '01-学习/子目录/x.md')?.id).toBe('f2');
    expect(folderOfPath(cfg, '01-学习/x.md')?.id).toBe('f1');
    expect(folderOfPath(cfg, '03-其他/x.md')).toBeNull();
    expect(folderOfPath(cfg, '')).toBeNull();
  });

  it('目录策略跟随全局；自己定了就用自己那档', () => {
    const cfg = base();
    expect(effectivePolicy(cfg, cfg.folders[0])).toBe('ask');
    expect(effectivePolicy(cfg, cfg.folders[1])).toBe('auto');
  });

  it('归一：路径去重、空 id 补号、同一目录不会出现两次', () => {
    const cfg = normalizeAutoConfig({      policy: 'ask',
      folders: [
        { id: '', path: '/01-学习/', addedAt: 1, policy: 'inherit' },
        { id: '', path: '01-学习', addedAt: 1, policy: 'inherit' },
        { id: 'x', path: '', addedAt: 1, policy: 'inherit' },
      ],
      excluded: [
        { path: 'a.md', folderId: null, reason: 'delete', at: 1 },
        { path: 'a.md', folderId: null, reason: 'manual', at: 2 },
      ],
    });
    expect(cfg.folders).toHaveLength(1);
    expect(cfg.folders[0].path).toBe('01-学习');
    expect(cfg.excluded).toHaveLength(1);
  });

  it('加目录：重复路径不新增；移除只清自己的例外，未归类不动', () => {
    let cfg = base();
    const added = addFolderToConfig(cfg, '02-项目', NOW);
    expect(added.added).toBe(false);
    expect(added.folder?.id).toBe('f3');

    const withFolder = addFolderToConfig(cfg, '03-新', NOW).config;
    cfg = addExclusionsToConfig(withFolder, ['01-学习/a.md', '01-学习/子目录/b.md', '99-孤儿/c.md'], 'delete', NOW);
    const removed = removeFolderFromConfig(cfg, 'f1');
    expect(removed.cleared).toBe(1); // 只清 f1 名下那条
    expect(removed.config.excluded.map((e) => e.path).sort()).toEqual(['01-学习/子目录/b.md', '99-孤儿/c.md']);
    expect(removed.config.excluded[0].folderId).toBe('f2');
  });

  it('改策略 / 暂停不动目录身份与名字', () => {
    let cfg = setFolderPolicyInConfig(base(), 'f1', 'notify');
    expect(cfg.folders.find((f) => f.id === 'f1')?.policy).toBe('notify');
    cfg = setFolderPausedInConfig(cfg, 'f1', true);
    expect(cfg.folders.find((f) => f.id === 'f1')?.paused).toBe(true);
    expect(cfg.folders.find((f) => f.id === 'f1')?.path).toBe('01-学习');
  });
});

describe('自动加入 · 改名与例外', () => {
  it('文件夹改名：目录路径、其下例外、归属一起改', () => {
    let cfg = addExclusionsToConfig(base(), ['01-学习/子目录/b.md', '02-项目/c.md'], 'delete', NOW);
    cfg = renameFolderInConfig(cfg, '01-学习', '10-学习');
    expect(cfg.folders.find((f) => f.id === 'f1')?.path).toBe('10-学习');
    expect(cfg.folders.find((f) => f.id === 'f2')?.path).toBe('10-学习/子目录');
    const b = cfg.excluded.find((e) => e.path === '10-学习/子目录/b.md');
    expect(b?.folderId).toBe('f2');
    expect(cfg.excluded.some((e) => e.path.startsWith('01-学习'))).toBe(false);
  });

  it('单篇改名：例外路径跟着走；移出所有目录后自动丢弃', () => {
    let cfg = addExclusionsToConfig(base(), ['01-学习/子目录/b.md'], 'manual', NOW);
    cfg = renameExclusionInConfig(cfg, '01-学习/子目录/b.md', '01-学习/子目录/c.md');
    expect(isExcluded(cfg, '01-学习/子目录/c.md')).toBe(true);
    expect(isExcluded(cfg, '01-学习/子目录/b.md')).toBe(false);

    cfg = dropOutOfScopeExclusions(renameExclusionInConfig(cfg, '01-学习/子目录/c.md', '03-外部/c.md'));
    expect(cfg.excluded).toHaveLength(0);
  });

  it('未归类可单独清空，不影响有归属的记录', () => {
    let cfg = addExclusionsToConfig(base(), ['01-学习/a.md', '99-孤儿/c.md'], 'delete', NOW);
    cfg = clearOrphanExclusionsFromConfig(cfg);
    expect(cfg.excluded.map((e) => e.path)).toEqual(['01-学习/a.md']);
  });

  it('恢复一条例外只删这一条', () => {
    let cfg = addExclusionsToConfig(base(), ['01-学习/a.md', '01-学习/b.md'], 'delete', NOW);
    cfg = removeExclusionFromConfig(cfg, '01-学习/a.md');
    expect(cfg.excluded.map((e) => e.path)).toEqual(['01-学习/b.md']);
  });

  it('本月统计：跨月归零，累计不归零', () => {
    let cfg = recordFolderAdds(base(), 'f1', 3, NOW);
    expect(monthAddedOf(cfg.folders[0], NOW)).toBe(3);
    expect(cfg.folders[0].addedTotal).toBe(3);
    const nextMonth = Date.UTC(2027, 0, 2);
    expect(monthAddedOf(cfg.folders[0], nextMonth)).toBe(0);
    cfg = recordFolderAdds(cfg, 'f1', 2, nextMonth);
    expect(monthAddedOf(cfg.folders[0], nextMonth)).toBe(2);
    expect(cfg.folders[0].addedTotal).toBe(5);
  });

  it('旧字段镜像：目录与例外各一份，降级可读', () => {
    const cfg = addExclusionsToConfig(base(), ['01-学习/a.md'], 'delete', NOW);
    expect(legacyFieldsOf(cfg)).toEqual({
      reviewWatchedFolders: ['01-学习', '01-学习/子目录', '02-项目'],
      reviewExcludedNotes: ['01-学习/a.md'],
    });
  });
});

describe('自动加入 · 文案与分组', () => {
  it('组头摘要：没设置 / 目录数 / 暂停数 / 策略', () => {
    expect(autoSummaryText(normalizeAutoConfig({ policy: 'ask', folders: [], excluded: [] }))).toBe('还没设置');
    let cfg = base();
    expect(autoSummaryText(cfg)).toBe('3 个文件夹 · 先问我');
    cfg = setFolderPausedInConfig(cfg, 'f1', true);
    expect(autoSummaryText(cfg)).toBe('3 个文件夹 · 1 个已暂停 · 先问我');
    expect(autoCounter(cfg)).toEqual({ total: 3, paused: 1 });
  });

  it('目录副标题：路径 · 已加入 · 本月新增（0 省略）', () => {
    const cfg = recordFolderAdds(base(), 'f1', 2, NOW);
    expect(folderSubtitle(cfg.folders[0], 120, NOW)).toBe('120 篇已加入 · 本月 +2');
    expect(folderSubtitle(cfg.folders[2], 0, NOW)).toBe('');
  });

  it('策略标签四档齐全', () => {
    expect(policyLabel('inherit')).toBe('跟随全局');
    expect(policyLabel('auto')).toBe('自动加入');
    expect(policyLabel('notify')).toBe('只提醒');
    expect(policyLabel('ask')).toBe('先问我');
  });

  it('例外按目录分组，未归类排最后', () => {
    const cfg = addExclusionsToConfig(base(), ['01-学习/子目录/b.md', '02-项目/c.md', '99-孤儿/d.md'], 'delete', NOW);
    const groups = exclusionGroups(cfg);
    expect(groups.map((g) => g.key)).toEqual(['f2', 'f3', 'orphan']);
    expect(groups[2].items[0].path).toBe('99-孤儿/d.md');
    expect(groups[2].orphan).toBe(true);
  });
});
