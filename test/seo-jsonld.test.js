'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildCouponListItem, sanitizeSeoEnhanceLd } = require('../scripts/product-ld');
const { __helpers: topicHelpers } = require('../scripts/build-topics');
const { __helpers: buildHelpers } = require('../scripts/build');

test('优惠列表只输出真实 ListItem，不冒充商品卖家', () => {
  const item = buildCouponListItem({
    title: '测试商品',
    clickURL: 'https://union.example.com/click/1',
    price: 99,
    pict_url: 'https://img.example.com/1.jpg',
  }, 1, 'https://coupon.zangeng.com/');
  assert.deepStrictEqual(item, {
    '@type': 'ListItem',
    position: 1,
    name: '测试商品',
    url: 'https://union.example.com/click/1',
  });
});

test('无外链时列表项回退聚合页，无商品字段', () => {
  const item = buildCouponListItem({ title: '测试商品' }, 2, 'https://coupon.zangeng.com/browse.html');
  assert.strictEqual(item.url, 'https://coupon.zangeng.com/browse.html');
  assert.strictEqual(item.item, undefined);
  assert.strictEqual(item.offers, undefined);
});

test('远程 Product 与 MerchantListing 递归过滤，内容型节点保留', () => {
  const input = [{
    '@context': 'https://schema.org',
    '@type': '@graph',
    '@graph': [
      { '@type': 'Article', headline: '真实文章' },
      { '@type': 'Product', name: '残缺商品', offers: { price: 10 } },
      { '@type': 'Offer', price: 10, priceCurrency: 'CNY' },
      { '@type': 'AggregateOffer', priceSpecification: { minPrice: 10 } },
      { '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', item: { '@type': 'MerchantListing' } }] },
    ],
  }];
  const output = sanitizeSeoEnhanceLd(input);
  assert.strictEqual(output.length, 1);
  assert.deepStrictEqual(output[0]['@graph'], [{ '@type': 'Article', headline: '真实文章' }]);
  assert.deepStrictEqual(output[0]['@graph'][0].headline, '真实文章');
});

test('场景导购 JSON-LD 不含 Product、Offer 或商家政策', () => {
  const html = topicHelpers.jsonLdBlock([
    { title: '测试商品', clickURL: 'https://union.example.com/click/1', price: 99 },
  ], { title: '测试场景', kw: '测试', desc: '场景描述' }, 'https://coupon.zangeng.com/topic/test.html', 'https://coupon.zangeng.com', '场景导语');
  const json = JSON.parse(html.match(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/i)[1]);
  const serialized = JSON.stringify(json);
  assert.match(serialized, /"@type":"ItemList"/);
  assert.doesNotMatch(serialized, /"@type":"(?:Product|Offer|MerchantListing)"/);
  assert.doesNotMatch(serialized, /shippingDetails|hasMerchantReturnPolicy|aggregateRating/);
});

test('构建期列表 JSON-LD 只包含 ItemList 与 ListItem', () => {
  const ld = buildHelpers.jsonLd([
    { title: '测试商品', clickURL: 'https://union.example.com/click/1', price: 99 },
  ], '测试榜单', 'https://coupon.zangeng.com/rank.html');
  const serialized = JSON.stringify(ld);
  assert.strictEqual(ld['@type'], 'ItemList');
  assert.strictEqual(ld.itemListElement[0]['@type'], 'ListItem');
  assert.doesNotMatch(serialized, /"@type":"(?:Product|Offer|AggregateOffer|MerchantListing)"/);
  assert.doesNotMatch(serialized, /shippingDetails|hasMerchantReturnPolicy|aggregateRating|gtin|brand/);
});

test('构建期详情页只输出 CollectionPage 与 BreadcrumbList', () => {
  const html = buildHelpers.detailPageShell({
    _id: '507f1f77bcf86cd799439011',
    tao_id: '123456',
    title: '测试商品',
    clickURL: 'https://union.example.com/click/1',
    pict_url: 'https://img.example.com/1.jpg',
    price: 99,
  }, []);
  const scripts = Array.from(html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi));
  assert.ok(scripts.length >= 1);
  const serialized = scripts.map(match => JSON.parse(match[1])).map(JSON.stringify).join('');
  assert.match(serialized, /"@type":"CollectionPage"/);
  assert.match(serialized, /"@type":"BreadcrumbList"/);
  assert.doesNotMatch(serialized, /"@type":"(?:Product|Offer|AggregateOffer|MerchantListing)"/);
  assert.doesNotMatch(serialized, /shippingDetails|hasMerchantReturnPolicy|aggregateRating|gtin|brand/);
});
