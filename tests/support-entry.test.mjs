import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  SUPPORT_BODY,
  SUPPORT_QR_ALT,
  SUPPORT_QR_NOTE,
  SUPPORT_TITLE,
} from '../src/supportCopy.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function jpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) break;
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if ([0xc0, 0xc1, 0xc2, 0xc3].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

test('打赏作者文案与手机端口径完全一致', () => {
  assert.equal(SUPPORT_TITLE, '打赏作者 · 为爱发电');
  assert.equal(
    SUPPORT_BODY,
    '云盘音乐是个人出于兴趣做的免费工具：不收费、无广告、无会员功能。如果它帮到了你，欢迎自愿打赏作者、为爱发电；不打赏也完全不影响任何功能。',
  );
  assert.equal(
    SUPPORT_QR_NOTE,
    '支付宝扫码 · 支持信用卡 / 花呗；收款方：一家小店。感谢你的支持！请确认收款方名称，谨防受骗。',
  );
  assert.match(SUPPORT_QR_ALT, /支付宝收款码/);
  assert.match(SUPPORT_QR_ALT, /一家小店/);
});

test('支持收款码已放进 public，构建源图仍是 1200×1800 的同一张图', () => {
  const file = path.join(root, 'public', 'support-qr.jpg');
  assert.equal(fs.existsSync(file), true, 'public/support-qr.jpg 必须存在，Vite 才会复制进 dist');
  const buf = fs.readFileSync(file);
  assert.equal(buf.length, 140101);
  assert.equal(
    crypto.createHash('sha256').update(buf).digest('hex').toUpperCase(),
    '16DF75B94F07A53BBCCA38F06781A4E52A09F41A4F83C5AA19E0C20F2BFF4167',
  );
  assert.deepEqual(jpegSize(buf), { width: 1200, height: 1800 });
});

test('SettingsView 有支持入口，SupportModal 使用 public 图片且有加载失败降级文案', () => {
  const settings = fs.readFileSync(path.join(root, 'src', 'components', 'SettingsView.tsx'), 'utf8');
  assert.match(settings, /import \{ SupportModal \} from '\.\/SupportModal'/);
  assert.match(settings, /\{SUPPORT_TITLE\}/);
  assert.match(settings, /\{SUPPORT_BODY\}/);
  assert.match(settings, /\{SUPPORT_TITLE\}/);
  assert.match(settings, /<SupportModal open=\{supportOpen\}/);

  const modal = fs.readFileSync(path.join(root, 'src', 'components', 'SupportModal.tsx'), 'utf8');
  assert.match(modal, /src="\.\/support-qr\.jpg"/);
  assert.match(modal, /alt=\{SUPPORT_QR_ALT\}/);
  assert.match(modal, /onError=\{\(\) => setQrFailed\(true\)\}/);
  assert.match(modal, /收款码图片未能加载/);
  assert.match(modal, />\s*\{SUPPORT_QR_NOTE\}\s*</);
});
