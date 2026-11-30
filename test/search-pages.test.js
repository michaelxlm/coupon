'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildSearchPages, rankCards, renderPage } = require('../scripts/build-search');

const snapshot = {
  browse: [
    { _id: '1', title: '茉莉奶茶 大杯', clickURL: 'https://example.test/1' },
    { _id: '2', title: '黑咖啡 尝鲜装', clickURL: 'https://example.test/2' },
  ],
  featured: [ { _id: '1', title: '茉莉奶茶 大杯' } ],
  rank: { week: [ { _id: '3', title: '<script>alert(1)</script> 奶茶', clickURL: 'javascript:alert(1)' } ] },
};

test('WO-367：关键词结果页可区分且无需 JS，空态不含 null', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coupon-search-'));
  try {
    const result = buildSearchPages(snapshot, { root, renderCard: card => `<a href="${card.clickURL}">${card.title}</a>` });
    assert.equal(result.cards, 3);
    assert.ok(result.terms >= 2);
    const files = fs.readdirSync(path.join(root, 'search'));
    const pages = files.filter(name => /^[a-f0-9]{16}\.html$/.test(name)).map(name => fs.readFileSync(path.join(root, 'search', name), 'utf8'));
    assert.ok(pages.some(html => html.includes('茉莉奶茶')));
    assert.ok(pages.some(html => html.includes('黑咖啡')));
    assert.ok(pages.every(html => html.includes('name="s"') && html.includes('action="/search"')));
    assert.ok(!pages.some(html => html.includes('PRERENDER:GRID:START')));
    const empty = fs.readFileSync(path.join(root, 'search', '_empty.html'), 'utf8');
    assert.match(empty, /暂无相关券/);
    assert.ok(!empty.includes('null'));
    const error = fs.readFileSync(path.join(root, 'search', '_error.html'), 'utf8');
    assert.match(error, /搜索服务暂不可用/);
    assert.match(fs.readFileSync(path.join(root, 'search', 'nginx-map.conf'), 'utf8'), /default "";/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('WO-367：标题精确命中优先，HTML 按文本转义', () => {
  const list = [ { title: '咖啡豆' }, { title: '黑咖啡' } ];
  assert.equal(rankCards(list, '黑咖啡')[0].title, '黑咖啡');
  const html = renderPage({ term: '<script>', cards: list, renderCard: card => card.title });
  assert.ok(!html.includes('<script>alert'));
  assert.match(html, /&lt;script&gt;/);
});
