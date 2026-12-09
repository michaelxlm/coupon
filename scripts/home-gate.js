#!/usr/bin/env node
'use strict';
/* ==========================================================================
   home-gate.js · 首页体积与结构化数据门禁（WO-396）
   --------------------------------------------------------------------------
   纯函数模块：输入首页 HTML 文本，输出违例数组。被 selfcheck.js 作为阻断项调用，
   同时可被单测直接注入放大后的产物，验证「人为放大体积 → 门禁失败」。

   规则：
     1. 首页 HTML ≤ 120,000 B（按 UTF-8 字节数，不是字符数）
     2. JSON-LD 恰好 1 个 ItemList、0 个 Article（券聚合站不是文章站）
     3. 首屏（前 6 张）图片必须显式带 width / height，防止 CLS
   ========================================================================== */

const HOME_MAX_BYTES = 120000;
const ABOVE_FOLD_IMAGES = 6;

function parseLdTypes(html) {
  const types = [];
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    let obj;
    try { obj = JSON.parse(m[1]); } catch (e) { continue; }
    const nodes = Array.isArray(obj) ? obj : (obj && obj['@graph'] ? obj['@graph'] : [obj]);
    nodes.forEach(function (n) { if (n && n['@type']) types.push(String(n['@type'])); });
  }
  return types;
}

function checkHome(html) {
  const problems = [];
  const text = String(html || '');
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > HOME_MAX_BYTES) {
    problems.push('首页 HTML ' + bytes + ' B 超过上限 ' + HOME_MAX_BYTES + ' B');
  }

  const types = parseLdTypes(text);
  const itemLists = types.filter(function (t) { return t === 'ItemList'; }).length;
  const articles = types.filter(function (t) { return t === 'Article'; }).length;
  if (itemLists !== 1) problems.push('首页 JSON-LD ItemList 数量 = ' + itemLists + '（应为 1）');
  if (articles !== 0) problems.push('首页 JSON-LD Article 数量 = ' + articles + '（券聚合站应为 0）');

  const imgs = text.match(/<img\b[^>]*>/gi) || [];
  imgs.slice(0, ABOVE_FOLD_IMAGES).forEach(function (tag, i) {
    if (!/\bwidth\s*=/.test(tag) || !/\bheight\s*=/.test(tag)) {
      problems.push('首屏第 ' + (i + 1) + ' 张图缺显式 width/height');
    }
  });

  return problems;
}

module.exports = { checkHome, parseLdTypes, HOME_MAX_BYTES, ABOVE_FOLD_IMAGES };
