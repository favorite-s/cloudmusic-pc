import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('捐赠入口已从设置页撤下（不再引用打赏卡片 / SupportModal / 收款码）', () => {
  const settings = read('src', 'components', 'SettingsView.tsx');
  assert.doesNotMatch(settings, /SupportModal|SUPPORT_TITLE|SUPPORT_BODY|support-card|support-open|打赏作者|收款码/);
  assert.doesNotMatch(settings, /from '\.\.\/supportCopy'/);
});

test('捐赠组件、文案与收款码资源均已移除', () => {
  assert.equal(fs.existsSync(path.join(root, 'src', 'components', 'SupportModal.tsx')), false);
  assert.equal(fs.existsSync(path.join(root, 'src', 'supportCopy.ts')), false);
  assert.equal(fs.existsSync(path.join(root, 'public', 'support-qr.jpg')), false);
  assert.equal(fs.existsSync(path.join(root, 'tests', 'support-entry-probe.mjs')), false);
});

test('关于区保留非商业说明（免费、无广告、无会员、不接受商业合作）', () => {
  const settings = read('src', 'components', 'SettingsView.tsx');
  assert.match(settings, /无广告 \/ 无会员/);
  assert.match(settings, /不接受商业合作/);
  assert.doesNotMatch(settings, /捐赠/);
  assert.match(settings, /作者：栖叶/);
});
