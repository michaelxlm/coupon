'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const B = require('../scripts/build-topics');
const H = B.__helpers;
const guard = require('../scripts/ad-law-guard');

const ROOT = path.resolve(__dirname, '..');
// 产物不入库：测试前按当前快照重新生成（与 CI 构建管线同口径）。
B.buildTopics(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/coupon-snapshot.json'), 'utf8')), 'https://coupon.zangeng.com');

test('WO-387 · 广告法门禁拦截最低价/全网最便宜/保证优惠', () => {
  for (const phrase of [ '最低价', '全网最便宜', '保证优惠', '100%省钱', '保 证 优 惠' ]) {
    assert.equal(guard.checkText(phrase).ok, false, phrase);
  }
  assert.equal(guard.checkText('优惠区间来自券池快照').ok, true);
});

test('WO-387 · 8 个主题分享卡 SVG 与 noindex 落地页由快照生成', () => {
  const topics = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/topics.json'), 'utf8'));
  const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/coupon-snapshot.json'), 'utf8'));
  assert.ok(topics.length >= 7);
  for (const t of topics) {
    const svgPath = path.join(ROOT, 'share', t.slug + '.svg');
    const htmlPath = path.join(ROOT, 'share', t.slug + '.html');
    assert.ok(fs.existsSync(svgPath), t.slug + ' SVG 缺失');
    assert.ok(fs.existsSync(htmlPath), t.slug + ' 落地页缺失');
    const svg = fs.readFileSync(svgPath, 'utf8');
    assert.match(svg, /width="1200" height="630"/);
    assert.ok(svg.includes(String(snap.updatedAt || '').slice(0, 10)), t.slug + ' 缺更新时间');
    const html = fs.readFileSync(htmlPath, 'utf8');
    assert.match(html, /noindex/);
    assert.match(html, /<link rel="canonical"/);
    for (const field of [ 'openid', 'orderId', '手机号', '收货地址' ]) {
      assert.ok(!html.includes(field), t.slug + ' 落地页含个人/订单字段');
    }
  }
});
