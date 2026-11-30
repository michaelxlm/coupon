#!/usr/bin/env node
'use strict';
/* ==========================================================================
   product-ld.js · 券列表 JSON-LD 与远程建议过滤的「宁缺毋错」单一口径（零依赖）
   --------------------------------------------------------------------------
   背景：Search Console 对「字段存在但不完整」判**严重问题**（网页直接不显示商家
   信息），对「字段整体缺失」只判非严重警告。同族两站都栽过：
     - 本站 calculator.html 给免费工具 WebApplication 挂 `offers.price:"0"`（2026-11-11 已移除）
     - store-web 车型详情骨架挂占位 Product + 空 offers（同日修复）
   旧写法 `price: Number(c.price) || 0`、`price: price || undefined`、
   `image: safeUrl(...) || undefined` 在数据缺字段时正好产出两种严重问题形态：
   「有 offers 却无有效 price」与「有 Product 却无 image」。即使图片与价格齐全，
   联盟快照仍缺品牌、GTIN、真实评分、配送与退货政策，不能据此声明商品销售。
   本站是第三方联盟优惠聚合与跳转页，不是商品卖家。快照没有品牌、GTIN、真实评分、
   配送或退货政策，因此不再输出 Product / Offer / MerchantListing，避免 Google 按
   商家信息校验后给出缺字段警告，也避免把「小满券仓」冒充实际商家。列表与详情页只输出
   真实的 ListItem / CollectionPage / BreadcrumbList；远程 SEO 建议同样过滤商品节点。
   中台真实商品模板的完整性校验在 main-api/app/utils/schemaTemplates.js。

   规则（buildCouponListItem）：
     1. 只保留列表位置、真实标题与可访问链接；无链接时回退当前聚合页 URL
     2. 不写 Product、Offer、review、aggregateRating、品牌、GTIN、配送或退货政策
   规则（sanitizeSeoEnhanceLd）：递归剔除 Product 族、MerchantListing 与 Offer 族节点，
   防止历史建议或 sites['*'] 回退重新把不完整商品标记注入本站。
   ========================================================================== */

/** 价格字段 → 正数；非正数 / 非法返回 0（用于门禁识别占位报价） */
function positivePrice(value) {
  const n = Number(value);
  return isFinite(n) && n > 0 ? n : 0;
}

/** 聚合优惠只声明为列表项，不声明为本站销售的商品。 */
function buildCouponListItem(coupon, position, fallbackUrl) {
  const c = coupon || {};
  const url = (typeof c.clickURL === 'string' && /^https?:\/\//i.test(c.clickURL.trim()) && c.clickURL.trim())
    || (typeof c.couponUrl === 'string' && /^https?:\/\//i.test(c.couponUrl.trim()) && c.couponUrl.trim())
    || (typeof c.item_url === 'string' && /^https?:\/\//i.test(c.item_url.trim()) && c.item_url.trim())
    || (c.item_url ? 'https://' + String(c.item_url).replace(/^https?:\/\//i, '') : '')
    || fallbackUrl;
  return {
    '@type': 'ListItem',
    position,
    name: String(c.title || '优惠券').trim(),
    url,
  };
}

const PRODUCT_TYPES = new Set([
  'Product', 'IndividualProduct', 'GroupProduct', 'SomeProducts',
  'MerchantListing', 'Offer', 'AggregateOffer',
]);

function typesOf(node) {
  const type = node && node['@type'];
  return Array.isArray(type) ? type.map(String) : (type == null ? [] : [String(type)]);
}

/** 递归过滤远程建议中的商品/报价节点；其余真实内容型 JSON-LD 原样保留。 */
function sanitizeSeoEnhanceLd(value) {
  if (Array.isArray(value)) {
    const list = value.map(sanitizeSeoEnhanceLd).filter(x => x !== null);
    return list.length ? list : null;
  }
  if (!value || typeof value !== 'object') return value;
  if (typesOf(value).some(t => PRODUCT_TYPES.has(t))) return null;
  const out = {};
  Object.keys(value).forEach((key) => {
    const next = sanitizeSeoEnhanceLd(value[key]);
    if (next !== null) out[key] = next;
  });
  // 商品子节点被剔除后，空 ListItem / 空 @graph 也必须整块移除，不能留下残缺节点。
  if (!Object.keys(out).some(key => key !== '@context' && key !== '@type')) return null;
  return out;
}

module.exports = { buildCouponListItem, sanitizeSeoEnhanceLd, positivePrice };
