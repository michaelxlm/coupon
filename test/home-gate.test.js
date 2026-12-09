'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkHome, parseLdTypes, HOME_MAX_BYTES } = require('../scripts/home-gate');

function jsonLd(obj) {
  return '<script type="application/ld+json">' + JSON.stringify(obj) + '</script>';
}

function goodHome() {
  return '<!DOCTYPE html><html><head>' +
    jsonLd({ '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: [] }) +
    '</head><body>' +
    '<img src="/a.jpg" width="300" height="300">' +
    '<img src="/b.jpg" width="300" height="300">' +
    '</body></html>';
}

test('合格首页：1 ItemList / 0 Article / 首屏图有显式尺寸', () => {
  assert.deepEqual(checkHome(goodHome()), []);
});

test('人为放大产物超过 120KB 时门禁失败', () => {
  const inflated = goodHome() + '<div>' + 'x'.repeat(HOME_MAX_BYTES) + '</div>';
  const problems = checkHome(inflated);
  assert.ok(problems.some(p => p.includes('超过上限')), '放大产物应触发体积违例');
});

test('Article 节点与 ItemList 缺失均被拦截', () => {
  const html = jsonLd({ '@type': 'Article' }) + jsonLd({ '@type': 'CollectionPage' });
  const problems = checkHome(html);
  assert.ok(problems.some(p => p.includes('ItemList 数量 = 0')));
  assert.ok(problems.some(p => p.includes('Article 数量 = 1')));
});

test('首屏前 6 张图缺 width/height 被拦截，第 7 张起不阻断', () => {
  let html = jsonLd({ '@type': 'ItemList' });
  for (let i = 0; i < 6; i++) html += '<img src="/' + i + '.jpg">';
  html += '<img src="/late.jpg">';
  const problems = checkHome(html);
  assert.equal(problems.filter(p => p.includes('首屏第')).length, 6);
});

test('parseLdTypes 兼容 @graph 数组', () => {
  const html = jsonLd({ '@graph': [{ '@type': 'ItemList' }, { '@type': 'FAQPage' }] });
  assert.deepEqual(parseLdTypes(html), ['ItemList', 'FAQPage']);
});
