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

test('P1-07：搜索页改为单一动态壳页，结果容器与检索脚本齐备', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coupon-search-'));
  try {
    const result = buildSearchPages(snapshot, { root, renderCard: card => `<a href="${card.clickURL}">${card.title}</a>` });
    assert.equal(result.cards, 3);
    assert.equal(result.shell, '_shell.html');
    const files = fs.readdirSync(path.join(root, 'search'));
    // 动态形态下不再按词预生成静态页，也不再产出 http 上下文 map
    assert.deepEqual(files.sort(), [ '_error.html', '_shell.html' ]);

    const shell = fs.readFileSync(path.join(root, 'search', '_shell.html'), 'utf8');
    // 结果容器 + 检索脚本 + 加载更多按钮
    assert.match(shell, /id="searchResults"/);
    assert.match(shell, /id="searchMoreBtn"/);
    assert.match(shell, /src="\/assets\/js\/search-page\.js"/);
    assert.match(shell, /src="\/assets\/js\/coupon-amount\.js"/);
    assert.match(shell, /name="s"/);
    assert.match(shell, /action="\/search"/);
    assert.ok(!shell.includes('PRERENDER:GRID:START'));
    assert.ok(!shell.includes('null'));

    const error = fs.readFileSync(path.join(root, 'search', '_error.html'), 'utf8');
    assert.match(error, /搜索服务暂不可用/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('P1-07a：主题 boot 不得出现嵌套 script 标签（旧形态会抛 Unexpected token 语法错误）', () => {
  const html = renderPage({ term: '', cards: [], renderCard: card => card.title, shell: true });
  assert.ok(!/<script>\s*<script>/.test(html), '不得出现 <script><script> 嵌套');
  // 首屏 boot 只有一个 script 标签，且是契约形态（IIFE + mrx_theme）
  const boots = html.match(/<script>\(function\(\)\{try\{function m\(q\)/g) || [];
  assert.equal(boots.length, 1, '主题 boot 应恰好出现一次');
  assert.match(html, /mrx_theme/);
});

test('P1-07a：构建产物中的空壳 <script></script> 会被归一，不残留嵌套', () => {
  // 复现旧形态：外层多包了一层 <script>
  const nested = '<html><head><script><script>(function(){try{var k="mrx_theme";}catch(e){}})();</script></script></head><body></body></html>';
  const tc = require('../../packages/theme-contract.js');
  const r = tc.applyBoot(nested, 'coupon', false);
  assert.ok(!/<script>\s*<script>/.test(r.html), '归一后不得残留嵌套');
  assert.ok(!/<script>\s*<\/script>/.test(r.html), '归一后不得残留空 script 壳');
  assert.equal((r.html.match(/<script/g) || []).length, 1);
});

test('WO-367：标题精确命中优先，HTML 按文本转义', () => {
  const list = [ { title: '咖啡豆' }, { title: '黑咖啡' } ];
  assert.equal(rankCards(list, '黑咖啡')[0].title, '黑咖啡');
  const html = renderPage({ term: '<script>', cards: list, renderCard: card => card.title });
  assert.ok(!html.includes('<script>alert'));
  assert.match(html, /&lt;script&gt;/);
});
