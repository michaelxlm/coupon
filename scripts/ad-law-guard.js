'use strict';

/**
 * WO-387 · 券单分享卡广告法禁词门禁（零依赖）
 * 口径与 main-api/app/service/coupon/content.js 的 SUPERLATIVE_RE 保持一致，
 * 并补齐 WO-387 点名的「保证优惠」承诺词。命中即拒绝生成分享卡文案。
 */
const FORBIDDEN = [
  /最低价/, /最便宜/, /全网最便宜/, /全网低/, /最高价/, /最省钱/, /最划算/, /最优惠/,
  /保证优惠/, /保证.*优惠/, /承诺.*优惠/, /百分百/, /100%/, /零风险/, /绝无仅有/,
  /史无前例/, /国家级/, /顶级/, /万能/, /第一品牌/,
];

function checkText(text) {
  const value = String(text || '').replace(/\s+/g, '');
  const hit = FORBIDDEN.find(re => re.test(value));
  return { ok: !hit, hit: hit ? hit.source : '' };
}

module.exports = { FORBIDDEN, checkText };
