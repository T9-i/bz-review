/**
 * 设置页授权组的两颗新按钮（2026-12-01，与 bill / Reader 对齐）。
 *
 * 免费时高级版那行要同时给出「查看功能对照」和「去购买」——只看得到功能表、
 * 不知道去哪买等于没给出口。有码时激活码行给「注销」——换码 / 退货 / 转手
 * 要先把旧码拿掉，不该逼用户去手改 data.json。
 *
 * review 的设置页是声明式 schema（core/settings-schema.ts 统一渲染），这里
 * 钉住 schema 的声明：按钮的存在、可见条件与各自调用的入口。按钮点下去的
 * 清码行为由 license-clear.test.ts 打在数据层，两边合起来才是完整链路。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(join(here, '..', 'src', 'review', 'settings-schema.ts'), 'utf8');

describe('授权组 · 注销与去购买', () => {
  it('激活码行有「注销」按钮，点了先过确认框再清码', () => {
    expect(schema).toContain("t('settings.lic.clear')");
    expect(schema).toContain('clearLicenseAndSave');
    expect(schema).toContain('openFlowDialog');
  });

  it('「注销」只在有码时显示，与「激活 / 重新激活」并列而非互斥', () => {
    /* 清码按钮在 paint 里按 currentLicenseCode 显隐，不参与 activate/relicense 的
       互斥态——两颗按钮共存于同一行。 */
    expect(schema).toMatch(/toggleDisplay\(clearBtn,\s*!!currentLicenseCode\(\)\)/);
    /* 同一行里激活 / 重新激活照旧在，没有被注销替换掉 */
    expect(schema).toContain("t('settings.lic.relicense')");
  });

  it('高级版行同时给出「查看功能对照」和「去购买」，都只在免费版显示', () => {
    expect(schema).toContain("t('settings.lic.compare')");
    expect(schema).toContain("t('unlock.buy')");
    expect(schema).toContain('activePurchaseUrl');
    expect(schema).toContain('visibleWhen: () => !isPaid()');
    /* 从 button 行换成 info 放两颗按钮后，仍要豁免分组徽标计数，
       否则「授权」组平白多算一项。 */
    expect(schema).toContain('actionOnly: true');
    const renderer = readFileSync(join(here, '..', 'src', 'core', 'settings-schema.ts'), 'utf8');
    expect(renderer).toContain("if (row.actionOnly) setting.settingEl.classList.add('bz-setting-action-row')");
  });
});
