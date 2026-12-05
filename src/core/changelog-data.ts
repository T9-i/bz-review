/* ============================================================
 * bz · 更新日志数据（core/changelog-data.ts，内置）
 *
 * 2026-11-02 用户拍板：**更新提示不再下载远端日志**，直接内置进 main.js——
 * 省掉一次网络往返、省掉「远端日志没跟上就弹上一版内容」这一整类问题，
 * 也让提示在离线时照常能弹。
 *
 * 2026-11-02 二次拍板：小窗里**把能拿到的历史版本全列出来**（保留最近 50 版），
 * 用户自己滚、自己点，不再按「上次看到哪版」掐区间，也就不必猜用户的升级路径。
 *
 * 数据来源，以及一次必须记住的翻车（2026-11-02 用户当场纠正）：
 *  - 1.35.0 起取自 downloads/bz-changelog.html（按 git tag 切块，与 Releases 一一对应）；
 *  - 曾按旧手册回填过 1.0.0 → 1.25.0 那 26 条——日期是「每周一一条、09-08 起每天一条」
 *    的**部署周记**，版本号是我照顺序硬套上去的，等于编了 26 个从未发布的版本。
 *    已整段删除。**宁可少，不许假**：内置日志是小窗唯一的真相源，混进假版本就是骗人。
 *  - 1.26.0 → 1.34.1 本来就没有日志块（当年版本号手写，不生成），不必补。
 *
 * 发版时的手工约定：每版发布前在这里**插到最前面**一条，version 必须与 manifest.json
 * 完全一致（`pickReleaseFor` 是全等匹配，不是就近匹配）。忘了加 = 这版不弹提示，
 * 不会弹错版本——这是刻意选的失败方向。条数超过 50 版时从末尾裁掉最旧的。
 * ============================================================ */
import { normalizeVersion } from './version';

/** 一条日志条目（domain 是域名小标签，sub 是弱化副行） */
export interface ChangelogEntry {
  domain: string;
  text: string;
  sub?: string;
}

/** 一个版本的日志块 */
export interface ChangelogRelease {
  version: string;
  date?: string;
  added?: ChangelogEntry[];
  improved?: ChangelogEntry[];
  fixed?: ChangelogEntry[];
}

/** 取与 version 完全相等的那个日志块；找不到 → null（调用方据此「不弹、不记账」） */
export function pickReleaseFor(releases: readonly ChangelogRelease[], version: string): ChangelogRelease | null {
  const target = normalizeVersion(version);
  if (!target) return null;
  return releases.find((r) => normalizeVersion(r?.version || '') === target) || null;
}

/** 这一版有多少条改动（三段求和） */
export function releaseEntryCount(release: ChangelogRelease): number {
  return (release.added?.length || 0) + (release.improved?.length || 0) + (release.fixed?.length || 0);
}

/**
 * 内置日志（**最新在前**，最多 50 版）。
 * 文案口径与 docs/note-v<版本>.md（以及由此产出的 docs/changelog.html）一致——
 * 同名同句，不要在这里另写一版。
 */
export const CHANGELOG_RELEASES: readonly ChangelogRelease[] = [
  {
    version: '1.2.0',
    date: '2026-12-05',
    added: [
      { domain: '按来源更新', text: '抽认卡、挖空、做题、媒体四种卡都能按原文重出，媒体文件会复制进复习目录。' },
    ],
    improved: [
      { domain: '自动加入', text: '设置里可以添加监控文件夹，新笔记按「自动加入 / 先问我 / 只提醒」处理，已有笔记能一起收编；文件夹改名后可以重新指过去，监控不再静默失效。' },
      { domain: '图片遮挡', text: '创建时直接在图上拖出遮挡框，八个方向都能调，带参考线与尺寸；右侧显示当前块，可以跳块、写提示或删除。' },
      { domain: '牌组与标签', text: '改成左右双栏，左边搜索、新建和勾选，右边看这张卡的归属与保存后的变化，一屏里完成。' },
      { domain: '编辑卡片', text: '编辑时可以直接换一种复习方式，同一方式沿用原题面，换方式才按新方式重出；排期与复习历史不动。' },
      { domain: '编辑关闭', text: '编辑卡有改动时关闭会二次确认，不再一下点掉。' },
      { domain: '手机抽屉', text: '设置、管理器、牌组等弹窗统一成底部抽屉，抓手能下拉关闭，键盘弹出时输入框不再被挡。' },
      { domain: 'Anki 导入', text: '后缀不对时按文件内容识别；牌组列表单独滚动、底栏固定，长牌组里改设置不再回顶。' },
      { domain: '反向卡', text: '多一个「让 AI 改写正反面」开关，默认关；AI 没接上就按机械对调生成，并明确提示。' },
    ],
    fixed: [
      { domain: '挖空卡', text: '对答案列出全部空位，答对打勾、答错打叉；设置里多一个「标点符号过滤」开关（默认关），漏打句号逗号不再算错；空位随内容伸缩，长答案不再被截断。' },
    ],
  },
  {
    version: '1.1.1',
    date: '2026-12-03',
    added: [
      { domain: '新版 Anki', text: '支持新版 Anki 导出的 .apkg / .colpkg，牌组、媒体、遮罩和复习进度都能带进来。' },
    ],
    improved: [
      { domain: '导入入口', text: '设置页把 Anki 整包导入收进独立分组，导入说明和状态集中在一处。' },
      { domain: '手机队列', text: '去掉队列底部的累计/连续统计，滚动区自己留出安全距离，最后一张卡不再被导航栏挡住。' },
    ],
  },
  {
    version: '1.1.0',
    date: '2026-12-03',
    added: [
      { domain: '管理页', text: '管理页分「牌组 / 卡牌」两种布局，状态、类型、牌组、标签都能叠着筛。' },
      { domain: '批量处理', text: '多选后能一次推 7 天、加标签、挂起或移出，不用一张张点。' },
      { domain: '卡片详情', text: '点开居中看正反面、记忆状态、最近复习与归属，常用动作都在底部。' },
      { domain: 'Anki 整包', text: '支持 .apkg / .colpkg 导入，可挑牌组、带媒体、还原遮罩与复习进度。' },
      { domain: '三种卡型', text: '创建页分文字、媒体、图片遮挡，后两种不经 AI 直接入库。' },
      { domain: '统计分页', text: '概览、时间、记忆、内容、成就分成五页，记住上次停留的那页。' },
      { domain: '设置折叠', text: '设置页改成折叠组，组头显示当前值与项数，默认收起。' },
    ],
    improved: [
      { domain: '顶栏', text: '三个页签带图标、改用 Reader 同款下划线，统计收进更多菜单，窄屏也不挤。' },
      { domain: '长列表', text: '一批只画 60 条，滚到底自动续上，上万张卡也不卡。' },
      { domain: '手机端', text: '统一字号与底部让位，导航栏和评级条不再互相压。' },
      { domain: '制卡面板', text: '去掉 2000 字上限与计数器，主按钮与选中态统一强调色。' },
      { domain: '卡片底部', text: '撤掉「回到原文」按钮，底部不再多一行，出处仍能在详情里看。' },
    ],
    fixed: [
      { domain: '图片遮挡', text: '复习时点一块露一块，创建时色块能拖能缩放；手机上长图能正常滑。' },
      { domain: '撤销评级', text: '按卡片 ID 找回，笔记改名后也能撤销回原排期。' },
      { domain: '文件树', text: '五种状态色改走主题变量，亮色与暗色下都能看清。' },
      { domain: '定时刷新', text: '60 秒轮询先看文件有没有变，没变不再全量读盘。' },
    ],
  },
  {
    version: '1.0.4',
    date: '2026-12-01',
    added: [
      { domain: '挖空卡', text: '新增「遮掩」形式，整句照看、空位盖灰块点开揭开，可与填空随时切换。' },
    ],
    improved: [
      { domain: '换方式', text: '切换复习方式直接用卡上旧题面，不再等 AI 重新生成。' },
    ],
  },
  {
    version: '1.0.3',
    date: '2026-11-25',
    improved: [
      { domain: '授权组', text: '状态行与 bz Reader 同一套写法，核对按钮跟着状态走，付费后不再多一行功能广告。' },
      { domain: '外语界面', text: '英文与繁体界面不再出现 QQ 群、QQ 频道和视频教程这些中文生态入口。' },
    ],
    fixed: [
      { domain: '鉴权头保护', text: '自定义请求头不能再盖掉密钥，填错也不会把请求变成 401。' },
    ],
  },
  {
    version: '1.0.2',
    date: '2026-11-21',
    fixed: [
      { domain: '上架检查', text: '修正依赖版本声明与锁文件，社区市场扫描不再报错。' },
    ],
  },
  {
    version: '1.0.1',
    date: '2026-11-21',
    fixed: [
      { domain: '上架兼容', text: '清掉社区市场扫描报的 CSS 与依赖问题。' },
      { domain: '界面字体', text: '改用 Obsidian 自带的界面与等宽字体，跟主题一致。' },
      { domain: '复制群号', text: '改用系统剪贴板，桌面和手机都能复制。' },
      { domain: '滑动条', text: '去掉已废弃的接口调用，数值仍在旁边内联显示。' },
    ],
  },
  {
    version: '1.0.0',
    date: '2026-11-21',
    added: [
      { domain: '工作台', text: '双栏复习工作台，五种卡片形态混排，切到哪张就换成哪种题面。' },
      { domain: '复习方式', text: '抽认卡、做题、填空、上下文、展开全文，每张卡各记各的方式。' },
      { domain: '加卡来源', text: '选中文字、划线一键、手动写、Markdown 导入，两步进计划。' },
      { domain: '加入流程', text: '笔记、选段、文件夹、阅读器、手动创建都走同一条流程，确认才入库。' },
      { domain: '挑内容', text: '从阅读器按划线或章节挑，AI 只挑值得长期记住的句子。' },
      { domain: '复习页签', text: '装了 bz Reader 后，书架多一个「复习」页签。' },
      { domain: '文件夹监听', text: '盯住指定文件夹，新笔记自动排进计划。' },
      { domain: 'Anki 导入', text: '直接读官方导出的 apkg，按名配对媒体，遮挡卡一起进来。' },
      { domain: '模板与媒体', text: '正反面字段自选，能放图和音频，图片遮挡卡点一下揭示。' },
      { domain: '牌组与标签', text: '自建牌组、随手打标签，筛选和按书档案都认。' },
      { domain: 'AI 重来', text: '卡片正反面可改，也能让 AI 按当前内容重出一版。' },
      { domain: 'FSRS-7', text: '双稳定性加难度动态描述，按目标留存率反推下一次间隔。' },
      { domain: '学习步骤', text: '新卡和重学先走 1 分钟加 10 分钟，毕业才进 FSRS。' },
      { domain: '参数拟合', text: '34 个权重随复习记录自动拟合，目标留存率默认 90% 可调。' },
      { domain: '间隔抖动', text: '2.5 天以上的间隔随机挪一点，把扎堆到期的卡摊开。' },
      { domain: '提前与逾期', text: '留存率掉到阈值以下提前进本轮，逾期有每日上限与提醒。' },
      { domain: '假期', text: '设结束日期，之前不提醒不算逾期，回来计划整体顺延。' },
      { domain: '负荷预测', text: '按未来 30 天算出每天复习量，提前看到哪天要挤时间。' },
      { domain: '记忆分析', text: '忘坡、水位、欠账、阶石、墨晶、矿层、批改环与四驻。' },
      { domain: '统计', text: '复习量账本、节律、热力与逾期分档，徽章单列成就页。' },
      { domain: '按书档案', text: '按书或文件夹汇总留存与逾期，一键导出 Markdown 报告。' },
      { domain: '管理器', text: '挂起、埋藏、恢复、手动排期、移出，不改 FSRS 排期。' },
      { domain: '备份回滚', text: '多份自动快照，任意时间点回滚，回滚前再留一份。' },
      { domain: '导出', text: '整包 JSON、CSV、统计 CSV、划线卡导出成笔记。' },
      { domain: '听卡片', text: '本地 TTS 朗读，离线可用、不按次收费，合成结果缓存。' },
      { domain: '跳回原文', text: '揭示答案后跳回书里那一句，老版本推来的卡也能兜底。' },
      { domain: '更多菜单', text: '筛选、数据、设置、成就和批量选择收进更多菜单。' },
      { domain: '英文界面', text: '界面、命令、通知与设置支持英文，语言跟随 Obsidian。' },
    ],
  },

];
