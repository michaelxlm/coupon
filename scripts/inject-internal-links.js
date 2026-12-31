#!/usr/bin/env node
'use strict';

/**
 * 孤儿页自动补链的构建期内链注入（静态构建单源 · WO-220 无人值守改造 · 2026-12-17）
 * @file inject-internal-links.js
 * @description
 *   各静态站在 build 之后、sync/发布之前调用本脚本：从 main-api 公开端点拉取本站的
 *   「孤儿页自动补链内链清单」，把每条 <a> 注入到**承接页 target 的正文区**（非 nav/footer），
 *   让零入链孤儿拿到真实正文入链。清单事实源是 main-api 的 orphanInternalLink 集合
 *   （GET /api/v1/front/content/internalLinks?site=<key>，只读、无鉴权、无 PII）。
 *
 *   设计纪律（与 apply-site-shell.js 同层约定）：
 *     - 单一事实源在 packages/static-build-kit/src，站点 scripts/ 副本由 sync-build.js --add 分发；
 *       已纳入 ADDABLE 白名单（WO-220 Phase 2 分站动作：2026-12-17 全量分发九站并接入 deploy.yml）。
 *     - 幂等：每次先吃掉旧的 data-seo-autolink 块再重建，绝不逐轮累加空行/重复 <a>；
 *     - 正文区限定：优先注入 </main> 前；无 main 回落 </footer> 前，再回落 </body> 前；
 *     - 越界护栏：正文若已自然链到该 href 则跳过（不重复），锚文本转义、只动本站 data、路径 normalize；
 *     - fail-open：拉取/解析任一环节失败都只 warn、不改产物，绝不阻断静态站构建。
 *
 * 用法：
 *   node scripts/inject-internal-links.js --site-key=notes --dry-run
 *   node scripts/inject-internal-links.js --site-key=notes --api-base=https://api.xuyiheng.com
 *
 * 环境变量：
 *   INTERNAL_LINKS_API_BASE  可选，默认 https://api.xuyiheng.com
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_API_BASE = 'https://api.xuyiheng.com';
const TIMEOUT = 12000;
const UA = 'Mozilla/5.0 (compatible; StaticBuildKit-InternalLinks/1.0)';
// 标记：注入块的 class 与 data 属性，复核/回滚/幂等都以它为准
const MARKER = 'data-seo-autolink';
const BLOCK_OPEN_RE = new RegExp(`<!--[\\s\\S]*?${MARKER}:start[\\s\\S]*?-->[\\s\\S]*?<!--[\\s\\S]*?${MARKER}:end[\\s\\S]*?-->`, 'i');

/** 解析命令行参数（kebab → camel），与 emit-seo-changes.js 同风格 */
function parseArgs(argv) {
  const opts = {
    root: process.cwd(),
    siteKey: '',
    apiBase: process.env.INTERNAL_LINKS_API_BASE || DEFAULT_API_BASE,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') { opts.dryRun = true; continue; }
    if (!arg.startsWith('--')) continue;
    const raw = arg.slice(2);
    const eq = raw.indexOf('=');
    const rawKey = eq >= 0 ? raw.slice(0, eq) : raw;
    let value = eq >= 0 ? raw.slice(eq + 1) : undefined;
    if (value === undefined) { i += 1; value = argv[i] || ''; }
    const key = rawKey.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    opts[key] = value;
  }
  return opts;
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeAttr(s) {
  return escapeHtml(s).replace(/"/g, '&quot;');
}

/**
 * 页面键 → 该键在静态站里可能对应的产物文件候选（相对 ROOT 的 POSIX 路径）
 * 与 main-api/utils/seoOrphanPage.pageKey 反向对齐：键已去 .html/去尾斜杠，这里补回常见形态
 * @param {String} key - 页面键，如 '/'、'/about'、'/en/tool'
 * @return {Array<String>} 由优先到次之的候选相对路径
 */
function fileCandidates(key) {
  const k = String(key || '').trim();
  if (!k || k === '/') return [ 'index.html' ];
  const clean = k.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!clean) return [ 'index.html' ];
  return [ `${clean}.html`, `${clean}/index.html`, clean ];
}

/**
 * 产物相对路径 → 站内 href（保持实际服务的 URL 形状：index → '/'，目录 index → '/dir/'）
 * @param {String} rel - 相对 ROOT 的产物路径
 * @return {String} 以 '/' 开头的 href
 */
function relToHref(rel) {
  const r = String(rel || '').replace(/\\/g, '/');
  if (r === 'index.html') return '/';
  if (/\/index\.html$/.test(r)) return '/' + r.replace(/index\.html$/, '');
  return '/' + r;
}

/**
 * 解析页面键到实际产物文件；找不到返回 null（越界防护：只认 ROOT 内、且确存在的文件）
 * @param {String} rootDir - 站点根目录
 * @param {String} key - 页面键
 * @return {{ rel:String, abs:String, href:String }|null}
 */
function resolveFile(rootDir, key) {
  for (const rel of fileCandidates(key)) {
    const abs = path.join(rootDir, rel);
    // 越界防护：解析后的绝对路径必须仍在 rootDir 之内
    const resolved = path.resolve(abs);
    if (!resolved.startsWith(path.resolve(rootDir) + path.sep) && resolved !== path.resolve(rootDir)) continue;
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      return { rel, abs: resolved, href: relToHref(rel) };
    }
  }
  return null;
}

/**
 * 构造注入块（HTML 字符串）；entries 为空返回 ''
 * @param {Array<{href:String, anchor:String}>} entries - 已去重、已剔除正文自然存在的链接
 * @return {String} 带 start/end 注释标记的注入块
 */
function buildBlock(entries) {
  if (!entries || !entries.length) return '';
  const links = entries.map(e => `<a href="${escapeAttr(e.href)}">${escapeHtml(e.anchor)}</a>`).join(' ');
  return `<!-- ${MARKER}:start --><nav class="seo-autolink-block" ${MARKER}="1" aria-label="相关文章">${links}</nav><!-- ${MARKER}:end -->`;
}

/**
 * 把内链条目注入单页 HTML（纯函数，可单测）
 * @param {String} html - 原页面 HTML
 * @param {Array<{href:String, anchor:String}>} entries - 本站该 target 页要补的内链
 * @return {{ html:String, changed:Boolean, injected:Number, skippedDup:Number, reason:String }}
 */
function injectIntoHtml(html, entries) {
  const src = String(html == null ? '' : html);
  const base = { html: src, changed: false, injected: 0, skippedDup: 0, reason: '' };
  if (!entries || !entries.length) {
    // 无内链：若曾注入过则清掉旧块（承接页不再需要补链时撤销），否则原样返回
    if (BLOCK_OPEN_RE.test(src)) return Object.assign(base, { html: src.replace(BLOCK_OPEN_RE, '').trim(), changed: true, reason: 'removed' });
    return Object.assign(base, { reason: 'no_entries' });
  }

  // 1) 先吃掉旧注入块，得到「干净页」，保证幂等（重跑不累加）
  const clean = src.replace(BLOCK_OPEN_RE, '');

  // 2) 去重 + 剔除正文里已自然链到的 href + 剔除无法区分页面的重复锚文本
  const seen = new Set();
  const anchorCount = new Map();
  for (const e of entries) {
    if (!e || !e.href || seen.has(e.href)) continue;
    seen.add(e.href);
    const anchor = String(e.anchor || e.href).trim();
    anchorCount.set(anchor, (anchorCount.get(anchor) || 0) + 1);
  }
  const toInject = [];
  let skippedDup = 0;
  for (const e of entries) {
    if (!e || !e.href) { skippedDup += 1; continue; }
    const anchor = String(e.anchor || e.href).trim();
    if ((anchorCount.get(anchor) || 0) > 1) { skippedDup += 1; continue; }
    // 正文（去块后）已存在指向该 href 的 <a>，不重复注入
    const natural = new RegExp(`<a\\b[^>]*href=["']${escapeAttr(e.href).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`, 'i');
    if (natural.test(clean)) { skippedDup += 1; continue; }
    toInject.push(e);
  }
  if (!toInject.length) return Object.assign(base, { skippedDup, reason: 'all_duplicate' });

  const block = buildBlock(toInject);

  // 3) 选注入点：</main> 前 > </footer> 前 > </body> 前；并做越界护栏（main 不成对则不硬塞）
  const mainOpens = (clean.match(/<main\b/gi) || []).length;
  const mainCloses = (clean.match(/<\/main>/gi) || []).length;
  let idx = -1;
  if (mainCloses === 1 && mainOpens === 1) {
    idx = clean.toLowerCase().lastIndexOf('</main>');
  }
  if (idx < 0) {
    const fc = clean.toLowerCase().lastIndexOf('</footer>');
    idx = fc >= 0 ? fc : clean.toLowerCase().lastIndexOf('</body>');
  }
  if (idx < 0) return Object.assign(base, { skippedDup, reason: 'no_insertion_point' });

  const out = clean.slice(0, idx) + block + clean.slice(idx);
  return { html: out, changed: true, injected: toInject.length, skippedDup, reason: 'ok' };
}

/**
 * 从 main-api 端点拉本站内链清单（fail-open：任何异常都返回空清单）
 * @param {Object} opts { siteKey, apiBase }
 * @return {Promise<Array<{target:String, links:Array<{to:String, anchor:String}>}>>}
 */
async function fetchInternalLinks(opts) {
  if (!opts.siteKey) return [];
  const url = `${String(opts.apiBase).replace(/\/+$/, '')}/api/v1/front/content/internalLinks?site=${encodeURIComponent(opts.siteKey)}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: ctl.signal, headers: { 'User-Agent': UA } });
    if (!res.ok) { console.warn(`[inject-internal-links] 端点返回 ${res.status}，跳过注入`); return []; }
    const json = await res.json();
    // main-api 统一响应封装为 {code,data,msg}（controller 走 ctx.helper.success）：先解包再取 links，
    // 兼容裸结构（无封装时 json.data 不存在则回落 json），与各站 fetch-content.js 的解包约定一致。
    const data = (json && json.data) ? json.data : json;
    return (data && Array.isArray(data.links)) ? data.links : [];
  } catch (e) {
    console.warn(`[inject-internal-links] 拉取内链清单失败（不影响构建）: ${e.message}`);
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.siteKey) {
    console.warn('[inject-internal-links] 缺 --site-key，跳过（不阻断构建）');
    return;
  }
  const rows = await fetchInternalLinks(opts);
  if (!rows.length) { console.log('[inject-internal-links] 本站无待注入内链，产物不变'); return; }

  let touched = 0;
  let links = 0;
  let dup = 0;
  for (const row of rows) {
    const file = resolveFile(opts.root, row.target);
    if (!file) { console.warn(`[inject-internal-links] 承接页未找到产物：${row.target}，跳过`); continue; }
    const entries = (row.links || []).map(l => {
      const orphan = resolveFile(opts.root, l.to);
      return { href: orphan ? orphan.href : relToHref(`${String(l.to).replace(/^\/+/, '')}.html`), anchor: l.anchor || l.to };
    }).filter(e => e.href);
    const html = fs.readFileSync(file.abs, 'utf8');
    const r = injectIntoHtml(html, entries);
    dup += r.skippedDup || 0;
    if (!r.changed) continue;
    touched += 1;
    links += r.injected || 0;
    if (opts.dryRun) {
      console.log(`[dry] ${file.rel} ← 注入 ${r.injected} 条（${r.reason}）`);
    } else {
      const tmp = file.abs + '.tmp';
      fs.writeFileSync(tmp, r.html, 'utf8');
      fs.renameSync(tmp, file.abs); // 原子替换，避免半写
    }
  }
  console.log(`[inject-internal-links] 站点 ${opts.siteKey}：改写 ${touched} 个承接页，注入 ${links} 条内链，去重跳过 ${dup}`);
}

module.exports = {
  DEFAULT_API_BASE,
  MARKER,
  parseArgs,
  fileCandidates,
  relToHref,
  resolveFile,
  buildBlock,
  injectIntoHtml,
  fetchInternalLinks,
};

if (require.main === module) {
  main().catch(err => {
    console.warn(`[inject-internal-links] 未预期错误（不影响部署）: ${err.message}`);
  });
}
