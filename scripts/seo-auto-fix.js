#!/usr/bin/env node
'use strict';

/**
 * 静态站 SEO 自动巡检 + 确定性修复（静态构建单源）
 * @file seo-auto-fix.js
 * @description
 *   在静态站部署管线最后一步（apply-site-shell / apply-zh-page-meta 之后、同步之前）执行：
 *     1. canonical 以 sitemap <loc> 为真值，缺失/重复/错误即纠正；
 *     2. hreflang 生成 en / zh-CN / x-default 三向互指，保留已有合法的 x-default 语义；
 *     3. 缺 WebPage 节点时补最小结构化数据（只取 title / description / url，不编造事实）；
 *     4. 站内绝对死链：仅在能唯一判定替代目标时重写（目录/index.html、无扩展目录、指纹资源）；
 *     5. 孤儿页：写入 sites.html 的补充入口标记块，使页壳导航可达。
 *
 *   纪律：
 *     - 只修确定性项；无法唯一判定的死链只报告（advisory），不猜改、不删链接、不阻断构建；
 *     - 不改 sitemap 的 loc / lastmod，只同步 xhtml:link hreflang；支持 sitemapindex 分片展开；
 *     - --write 落盘，--check 只读且发现可修项即 exit 1；
 *     - 源码在 packages/static-build-kit/src，站点 scripts/ 副本由 sync-build.js --add 分发。
 *
 * 用法：
 *   node scripts/seo-auto-fix.js --write --site-key=color-tool --base-url=https://2002cs.com
 *   node scripts/seo-auto-fix.js --check --site-key=color-tool --base-url=https://2002cs.com
 *   在工作区根调用时按 --site-key 自动推导站点根目录（也可用 --root 显式指定），不会扫全工作区。
 */

const fs = require('fs');
const path = require('path');
const { canonicalUrl, readSitemapLocs } = require('./emit-seo-changes');

const SKIP = new Set([ 'node_modules', '.git', '.github', 'scripts', 'data', 'templates', 'reports' ]);
const ORPHAN_MARK = 'SEO-AUTO-FIX:ORPHANS';
const WEBPAGE_ATTR = 'data-seo-auto-fix="webpage"';

function parseArgs(argv) {
  const opts = {
    root: '',
    sitemaps: [ 'sitemap.xml' ],
    hub: 'sites.html',
    siteKey: '',
    baseUrl: '',
    write: false,
    check: false,
  };
  for (const arg of argv) {
    if (arg === '--write') { opts.write = true; continue; }
    if (arg === '--check') { opts.check = true; continue; }
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    const rawKey = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    let value = eq >= 0 ? arg.slice(eq + 1) : '';
    const key = rawKey.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (!value) continue;
    if (key === 'sitemap') {
      const list = value.split(',').map(s => s.trim()).filter(Boolean);
      opts.sitemaps = opts.sitemaps.concat(list);
      opts.sitemap = list[0];
    } else {
      opts[key] = value;
    }
  }
  return opts;
}

function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) { return out; }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (!SKIP.has(ent.name)) walk(full, out);
    } else if (ent.name.endsWith('.html')) {
      out.push(full);
    }
  }
  return out;
}

function relOf(root, file) {
  return path.relative(root, file).replace(/\\/g, '/');
}

function escapeAttr(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtml(value) {
  return escapeAttr(value);
}

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function attrValue(tag, name) {
  const doubleRe = new RegExp(`\\b${name}="([^"]*)"`, 'i');
  const singleRe = new RegExp(`\\b${name}='([^']*)'`, 'i');
  const m = doubleRe.exec(tag) || singleRe.exec(tag);
  return m ? m[1] : '';
}

function fileForUrl(root, baseUrl, url) {
  const u = new URL(url, baseUrl);
  let p = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  if (!p) return path.join(root, 'index.html');
  if (p.endsWith('/')) p += 'index.html';
  else if (!/\.[a-z0-9]+$/i.test(p)) p += '/index.html';
  return path.join(root, p.replace(/\//g, path.sep));
}

function comparePath(pathname) {
  let p = decodeURIComponent(String(pathname || '')).replace(/^\/+/, '');
  if (!p) return '/';
  if (p.endsWith('/index.html')) p = p.slice(0, -'index.html'.length);
  if (!p.endsWith('/') && !/\.[a-z0-9]+$/i.test(p)) p += '/';
  return '/' + p;
}

function pathnameOf(url, baseUrl) {
  return new URL(url, baseUrl).pathname;
}

function isNoindex(html) {
  return /<meta\b[^>]*\bname=["']robots["'][^>]*\bcontent=["'][^"']*noindex/i.test(html)
    || /<meta\b[^>]*\bcontent=["'][^"']*noindex[^"']*["'][^>]*\bname=["']robots["']/i.test(html);
}

function titleOf(html) {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? m[1].replace(/<[^>]+>/g, '').trim() : '';
}

function descriptionOf(html) {
  const m = /<meta\b[^>]*\bname=["']description["'][^>]*\bcontent=["']([^"']*)["']/i.exec(html)
    || /<meta\b[^>]*\bcontent=["']([^"']*)["'][^>]*\bname=["']description["']/i.exec(html);
  return m ? m[1].trim() : '';
}

function insertBeforeHeadClose(html, block) {
  if (/<\/head\s*>/i.test(html)) return html.replace(/<\/head\s*>/i, block + '\n</head>');
  if (/<body\b/i.test(html)) return html.replace(/<body\b/i, block + '\n<body');
  return html;
}

function ensureCanonical(html, desired) {
  const re = /<link\b[^>]*\brel=["']canonical["'][^>]*>/gi;
  const hits = html.match(re) || [];
  if (hits.length === 1 && canonicalUrl(attrValue(hits[0], 'href'), desired) === canonicalUrl(desired)) {
    return { html, changed: false };
  }
  let out = hits.length ? html.replace(re, '') : html;
  out = insertBeforeHeadClose(out, '<link rel="canonical" href="' + escapeAttr(desired) + '">');
  return { html: out, changed: true };
}

function existingAlternateList(html) {
  const tags = html.match(/<link\b[^>]*\brel=["']alternate["'][^>]*>/gi) || [];
  return tags.map(tag => [ attrValue(tag, 'hreflang').toLowerCase(), attrValue(tag, 'href') ])
    .filter(([ lang ]) => lang);
}

function existingAlternates(html) {
  const out = {};
  existingAlternateList(html).forEach(([ lang, href ]) => { out[lang] = href; });
  return out;
}

function counterpartUrl(url, baseUrl, locSet) {
  const u = new URL(url, baseUrl);
  const p = u.pathname;
  let otherPath;
  if (p.startsWith('/en')) {
    const rest = p.slice(3);
    otherPath = rest || '/';
  } else if (p === '/') {
    otherPath = '/en/';
  } else {
    otherPath = '/en' + p;
  }
  const other = canonicalUrl(otherPath, baseUrl);
  return locSet.has(other) ? other : '';
}

function alternateLinks(html, url, baseUrl, locSet) {
  const enUrl = url.indexOf('/en/') >= 0 ? url : counterpartUrl(url, baseUrl, locSet);
  const zhUrl = url.indexOf('/en/') >= 0 ? counterpartUrl(url, baseUrl, locSet) : url;
  const prev = existingAlternates(html);
  const desired = [];
  if (enUrl) desired.push([ 'en', enUrl ]);
  if (zhUrl) desired.push([ 'zh-CN', zhUrl ]);
  const prevDefault = prev['x-default'] ? canonicalUrl(prev['x-default']) : '';
  const validPrevDefault = prevDefault && locSet.has(prevDefault) ? prevDefault : '';
  const xDefaultCandidates = [ validPrevDefault, zhUrl, enUrl, url ].filter(Boolean);
  desired.push([ 'x-default', xDefaultCandidates[0] ]);
  return desired.map(([ lang, href ]) =>
    '<link rel="alternate" hreflang="' + escapeAttr(lang) + '" href="' + escapeAttr(href) + '">');
}

function ensureHreflang(html, url, baseUrl, locSet) {
  const desiredPairs = alternateLinks(html, url, baseUrl, locSet).map(tag => [
    attrValue(tag, 'hreflang').toLowerCase(),
    attrValue(tag, 'href'),
  ]);
  const currentPairs = existingAlternateList(html);
  const same = currentPairs.length === desiredPairs.length
    && desiredPairs.every(([ lang, href ], i) => currentPairs[i][0] === lang && currentPairs[i][1] === href);
  if (same) return { html, changed: false };
  const re = /<link\b[^>]*\brel=["']alternate["'][^>]*\bhreflang=["'][^"']+["'][^>]*>/gi;
  const out = currentPairs.length ? html.replace(re, '') : html;
  return { html: insertBeforeHeadClose(out, alternateLinks(html, url, baseUrl, locSet).join('\n')), changed: true };
}

function jsonLdNodes(html) {
  const blocks = [];
  const invalid = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    if (!/type=["']application\/ld\+json["']/i.test(m[1])) continue;
    let parsed;
    try { parsed = JSON.parse(m[2]); } catch (err) { invalid.push(err.message); continue; }
    const nodes = Array.isArray(parsed) ? parsed : (parsed && parsed['@graph']) ? parsed['@graph'] : [ parsed ];
    blocks.push({ tag: m[0], nodes });
  }
  return { blocks, invalid };
}

function hasWebPage(nodes) {
  return nodes.some(node => {
    const types = Array.isArray(node && node['@type']) ? node['@type'] : [ node && node['@type'] ];
    return types.some(t => String(t).toLowerCase() === 'webpage');
  });
}

function ensureJsonLdWebPage(html, url, baseUrl, title, description) {
  const parsed = jsonLdNodes(html);
  if (parsed.invalid.length) return { html, changed: false, unresolved: parsed.invalid.length };
  if (parsed.blocks.some(block => hasWebPage(block.nodes))) return { html, changed: false, unresolved: 0 };

  const data = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    '@id': url + '#webpage',
    url,
    name: title || url,
    isPartOf: { '@type': 'WebSite', url: baseUrl },
  };
  if (description) data.description = description;
  const json = JSON.stringify(data, null, 2).replace(/</g, '\\u003c');
  const block = '<script type="application/ld+json" ' + WEBPAGE_ATTR + '>\n' + json + '\n</script>';
  return { html: insertBeforeHeadClose(html, block), changed: true, unresolved: 0 };
}

function ensureSitemapAlternates(xml, baseUrl, locSet, noindexPaths) {
  const urlRe = /<url\b[\s\S]*?<\/url>/gi;
  let changed = false;
  let count = 0;
  const out = xml.replace(urlRe, entry => {
    const locMatch = /<loc>\s*([^<]+?)\s*<\/loc>/i.exec(entry);
    if (!locMatch) return entry;
    const loc = canonicalUrl(locMatch[1].replace(/&amp;/g, '&'));
    if (noindexPaths.has(comparePath(pathnameOf(loc, baseUrl)))) return entry;
    // 把 xhtml:link 归一为 link 后传给 alternateLinks，保留已有的 x-default 指向。
    const links = alternateLinks(entry.replace(/<xhtml:link\b/gi, '<link'), loc, baseUrl, locSet);
    const indentMatch = /^[ \t]*(?=<loc\b)/im.exec(entry);
    const indent = indentMatch ? indentMatch[0] : '    ';
    const xhtml = links.map(hrefTag => indent + hrefTag.replace(/^<link /, '<xhtml:link ').replace(/>$/, ' />')).join('\n') + '\n';
    // 必须整行移除旧的 xhtml:link，再按 </url> 原缩进插回，保证 --write → --check 幂等。
    const without = entry.replace(/[ \t]*<xhtml:link\b[^>]*\/?>[ \t]*(?:\r?\n)?/gi, '');
    const next = without.replace(/([ \t]*)(<\/url>)/i, xhtml + '$1$2');
    if (next !== entry) changed = true;
    count += 1;
    return next;
  });
  let finalOut = out;
  if (changed && !/\bxmlns:xhtml=/.test(finalOut)) {
    finalOut = finalOut.replace(/<urlset\b/i, '<urlset xmlns:xhtml="http://www.w3.org/1999/xhtml"');
  }
  return { xml: finalOut, changed, count };
}

function localTargetFromHref(href, root) {
  let p = href.split('?')[0].split('#')[0];
  try { p = decodeURIComponent(p); } catch (err) { return ''; }
  const normalized = path.posix.normalize('/' + p.replace(/^\/+/, '')).replace(/^\/+/, '');
  if (!normalized) return path.join(root, 'index.html');
  return path.join(root, normalized.replace(/\//g, path.sep));
}

function uniqueExistingCandidate(href, root) {
  const clean = href.split('?')[0].split('#')[0];
  if (!clean) return '';
  let rel = clean.replace(/^\/+/, '');
  try { rel = decodeURIComponent(rel); } catch (err) { return ''; }
  rel = path.posix.normalize('/' + rel).replace(/^\/+/, '');
  const candidates = [];
  if (/index\.html$/i.test(rel)) candidates.push(rel.slice(0, -'index.html'.length));
  if (/\.html$/i.test(rel)) {
    candidates.push(rel.replace(/\.html$/i, '/'));
    candidates.push(rel.replace(/\.html$/i, 'index.html'));
  }
  if (!rel.endsWith('/') && !path.extname(rel)) candidates.push(rel + '/');
  if (rel.endsWith('/')) {
    candidates.push(rel + 'index.html');
    candidates.push(rel.replace(/\/$/, '.html'));
  }
  const found = candidates.find(c => fs.existsSync(path.join(root, c.replace(/\//g, path.sep))));
  if (found) return found;

  const fp = /^(.*)\.([A-Za-z0-9_-]{8,12})(\.[^./]+)$/.exec(rel);
  if (fp) return '';
  const m = /^(.*?)(\.[^./]+)$/.exec(rel);
  if (!m) return '';
  const dir = path.join(root, path.dirname(m[1]).replace(/\//g, path.sep));
  const base = path.basename(m[1]);
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch (err) { return ''; }
  const matches = entries.filter(name =>
    new RegExp('^' + escapeRe(base) + '\\.[A-Za-z0-9_-]{8,12}' + escapeRe(m[2]) + '$', 'i').test(name));
  if (matches.length !== 1) return '';
  return (path.dirname(m[1]) === '.' ? '' : path.dirname(m[1]) + '/' + matches[0]);
}

function repairDeadLinks(root, files, write) {
  const hrefRe = /(href|src)="(\/[^"]*)"/g;
  const fixed = [];
  const unresolved = [];
  files.forEach(file => {
    const original = fs.readFileSync(file, 'utf8');
    let html = original;
    let m;
    while ((m = hrefRe.exec(original)) !== null) {
      const href = m[2];
      const target = localTargetFromHref(href, root);
      if (!target || fs.existsSync(target)) continue;
      const replacement = uniqueExistingCandidate(href, root);
      if (!replacement) {
        unresolved.push(relOf(root, file) + ' → ' + href);
        continue;
      }
      const suffix = href.slice(href.split('?')[0].split('#')[0].length);
      const nextHref = '/' + replacement.replace(/^\/+/, '') + suffix;
      html = html.replace(new RegExp('(' + m[1] + '=")' + escapeRe(href) + '(")', 'g'), '$1' + nextHref.replace(/\$/g, '$$$$') + '$2');
      fixed.push(relOf(root, file) + ': ' + href + ' → ' + nextHref);
    }
    if (html !== original && write) fs.writeFileSync(file, html, 'utf8');
  });
  return { fixed, unresolved, changed: fixed.length > 0 };
}

function resolveInboundPath(pageRel, href) {
  if (!href) return '';
  const clean = href.split('?')[0].split('#')[0];
  if (!clean || /^(?:https?:|mailto:|tel:|javascript:|\/\/)/i.test(clean)) return '';
  const dir = path.posix.dirname('/' + pageRel.replace(/\\/g, '/'));
  const full = clean.startsWith('/') ? clean : path.posix.join(dir, clean);
  return comparePath(path.posix.normalize(full));
}

function findOrphans(root, files, sitemapPaths, noindexPaths) {
  const inbound = new Map();
  files.forEach(file => {
    const pageRel = relOf(root, file);
    const html = fs.readFileSync(file, 'utf8');
    const re = /href="([^"]*)"/gi;
    let m;
    const self = comparePath('/' + pageRel);
    while ((m = re.exec(html)) !== null) {
      const target = resolveInboundPath(pageRel, m[1]);
      if (!target || target === self) continue;
      if (!inbound.has(target)) inbound.set(target, new Set());
      inbound.get(target).add(self);
    }
  });
  return sitemapPaths.filter(p => p !== '/sites.html' && !noindexPaths.has(p) && !inbound.has(p));
}

function renderOrphanBlock(orphans) {
  if (!orphans || !orphans.length) return '';
  const items = orphans.map(o =>
    '      <li><a href="' + escapeAttr(o.href) + '">' + escapeHtml(o.title || o.href) + '</a></li>').join('\n');
  return '<!-- ' + ORPHAN_MARK + ':START -->\n' +
    '<section class="ss-seo-orphans" data-seo-orphan-count="' + orphans.length + '">\n' +
    '  <h2>补充收录入口</h2>\n' +
    '  <ul>' + (items ? '\n' + items + '\n    ' : '') + '</ul>\n' +
    '</section>\n' +
    '<!-- ' + ORPHAN_MARK + ':END -->';
}

function ensureOrphanBlock(html, block) {
  const re = new RegExp('<!--\\s*' + escapeRe(ORPHAN_MARK) + ':START\\s*-->[\\s\\S]*?<!--\\s*' + escapeRe(ORPHAN_MARK) + ':END\\s*-->\\s*', 'i');
  if (!block) return html.replace(re, '');
  if (re.test(html)) return html.replace(re, block);
  if (/<\/main\s*>/i.test(html)) return html.replace(/<\/main\s*>/i, block + '\n</main>');
  return insertBeforeHeadClose(html, block);
}

function firstLoc(root, file) {
  const locs = fs.existsSync(file) ? readSitemapLocs(root, path.relative(root, file) || 'sitemap.xml') : [];
  return locs[0] ? new URL(locs[0]).origin : '';
}

function collectSitemapFiles(root, sitemapRels, baseUrl) {
  const seen = new Set();
  const files = [];
  const rels = Array.isArray(sitemapRels) ? sitemapRels : [ sitemapRels || 'sitemap.xml' ];
  const queue = rels.map(s => path.resolve(root, s));
  let origin = '';
  try { origin = baseUrl ? new URL(baseUrl).origin : ''; } catch (err) { origin = ''; }
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file) || !fs.existsSync(file)) continue;
    seen.add(file);
    files.push(file);
    const xml = fs.readFileSync(file, 'utf8');
    if (!/<sitemapindex\b/i.test(xml)) continue;
    let m;
    const re = /<loc>\s*([\s\S]*?)\s*<\/loc>/gi;
    while ((m = re.exec(xml)) !== null) {
      const loc = canonicalUrl(m[1].replace(/&amp;/g, '&'));
      let p;
      try {
        const u = new URL(loc, baseUrl);
        if (origin && u.origin !== origin) continue;
        p = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      } catch (err) { continue; }
      if (!p || !/\.xml$/i.test(p)) continue;
      queue.push(path.resolve(root, p.replace(/\//g, path.sep)));
    }
  }
  return files;
}

function isSiteDir(dir) {
  return fs.existsSync(path.join(dir, 'sitemap.xml')) || fs.existsSync(path.join(dir, 'index.html'));
}

/**
 * 解析站点根目录：
 *   - 显式 --root 永远优先（CI / 单测 / 任意自定义目录）；
 *   - 无 --site-key 时沿用 cwd；
 *   - CI 在站点目录执行（cwd 即 --site-key 站点根）时保持原行为；
 *   - 在工作区根执行且给出 --site-key 时，按站点键推导 <workspace>/<site-key>，
 *     避免默认 cwd 扫整个工作区；推不出来则明确报错要求显式 --root。
 */
function resolveSiteRoot(opts) {
  const cwd = path.resolve(process.cwd());
  const siteKey = String(opts.siteKey || '').trim();
  if (opts.root) return { root: path.resolve(opts.root) };
  if (!siteKey) return { root: cwd };
  if (!/^[A-Za-z0-9_-]+$/.test(siteKey)) {
    return { error: `非法 --site-key=${siteKey}（仅允许字母/数字/连字符/下划线），请显式传入 --root=<站点目录>` };
  }
  if (path.basename(cwd) === siteKey && isSiteDir(cwd)) return { root: cwd };
  const candidates = [...new Set([
    path.resolve(cwd, siteKey),
    path.resolve(__dirname, '..', '..', '..', siteKey), // packages/static-build-kit/src 单源
    path.resolve(__dirname, '..', '..', siteKey),       // <site>/scripts 分发副本
  ])];
  const root = candidates.find(isSiteDir);
  if (root) return { root };
  return { error: `无法按 --site-key=${siteKey} 推导站点根目录（已尝试 ${candidates.join('、')}）；请切换到站点目录执行，或显式传入 --root=<站点目录>` };
}

function runAutoFix(opts) {
  const resolved = resolveSiteRoot(opts);
  if (resolved.error) return { ok: false, error: resolved.error };
  const root = resolved.root;
  const hubFile = path.resolve(root, opts.hub || 'sites.html');
  const baseUrl = opts.baseUrl || firstLoc(root, path.resolve(root, (Array.isArray(opts.sitemaps) ? opts.sitemaps[0] : opts.sitemap) || 'sitemap.xml'));
  const sitemapFiles = collectSitemapFiles(root, opts.sitemaps, baseUrl);
  if (!baseUrl) return { ok: false, error: '缺少 --base-url 且 sitemap 为空' };

  const locs = [];
  const locSeen = new Set();
  sitemapFiles.forEach(file => {
    readSitemapLocs(root, path.relative(root, file) || 'sitemap.xml').forEach(loc => {
      if (locSeen.has(loc)) return;
      locSeen.add(loc);
      locs.push(loc);
    });
  });
  const locSet = locSeen;
  const files = walk(root, []);
  const pages = [];
  const noindexPaths = new Set();
  locs.forEach(loc => {
    const file = fileForUrl(root, baseUrl, loc);
    if (!/\.html?$/i.test(file) || !fs.existsSync(file)) return;
    const html = fs.readFileSync(file, 'utf8');
    const compare = comparePath(pathnameOf(loc, baseUrl));
    if (isNoindex(html)) { noindexPaths.add(compare); return; }
    pages.push({ loc, file, html, compare, title: titleOf(html), description: descriptionOf(html) });
  });

  const report = {
    ok: true,
    siteKey: opts.siteKey || '',
    pages: pages.length,
    canonicalFixed: 0,
    hreflangFixed: 0,
    jsonldFixed: 0,
    sitemapAlternatesFixed: 0,
    deadLinksFixed: 0,
    deadLinksUnresolved: 0,
    orphansLinked: 0,
    issues: [],
  };

  let anyFileChanged = false;
  pages.forEach(page => {
    let html = page.html;
    let changed = false;
    const canonical = ensureCanonical(html, page.loc);
    if (canonical.changed) { html = canonical.html; changed = true; report.canonicalFixed += 1; }
    const hreflang = ensureHreflang(html, page.loc, baseUrl, locSet);
    if (hreflang.changed) { html = hreflang.html; changed = true; report.hreflangFixed += 1; }
    const jsonld = ensureJsonLdWebPage(html, page.loc, baseUrl, page.title, page.description);
    if (jsonld.changed) { html = jsonld.html; changed = true; report.jsonldFixed += 1; }
    if (jsonld.unresolved) report.issues.push('jsonld-invalid:' + relOf(root, page.file));
    if (changed) {
      report.issues.push('meta:' + relOf(root, page.file));
      if (opts.write) { fs.writeFileSync(page.file, html, 'utf8'); anyFileChanged = true; }
    }
  });

  sitemapFiles.forEach(sitemapFile => {
    const sitemapXml = fs.existsSync(sitemapFile) ? fs.readFileSync(sitemapFile, 'utf8') : '';
    if (!sitemapXml || /<sitemapindex\b/i.test(sitemapXml)) return;
    const sitemapFix = ensureSitemapAlternates(sitemapXml, baseUrl, locSet, noindexPaths);
    if (sitemapFix.changed) {
      report.sitemapAlternatesFixed += 1;
      report.issues.push('sitemap:alternates');
      if (opts.write) { fs.writeFileSync(sitemapFile, sitemapFix.xml, 'utf8'); anyFileChanged = true; }
    }
  });

  const dead = repairDeadLinks(root, files, opts.write === true);
  report.deadLinksFixed = dead.fixed.length;
  report.deadLinksUnresolved = dead.unresolved.length;
  report.deadLinkDetails = dead.fixed;
  report.deadLinkUnresolvedDetails = dead.unresolved;
  // 不能唯一判定的死链只报告、不猜改，也不作为构建门禁失败（advisory）。
  if (dead.changed) report.issues.push('links');
  if (dead.changed && opts.write) anyFileChanged = true;

  if (fs.existsSync(hubFile)) {
    const orphans = findOrphans(root, files, pages.map(p => p.compare), noindexPaths);
    const hubHtml = fs.readFileSync(hubFile, 'utf8');
    const re = new RegExp('<!--\\s*' + escapeRe(ORPHAN_MARK) + ':START\\s*-->[\\s\\S]*?<!--\\s*' + escapeRe(ORPHAN_MARK) + ':END\\s*-->', 'i');
    const current = (hubHtml.match(re) || [ '' ])[0];
    const byHref = new Map();
    orphans.forEach(p => {
      const match = pages.find(page => page.compare === p);
      const href = pathnameOf(match ? match.loc : p, baseUrl);
      byHref.set(href, { href, title: match ? match.title : '' });
    });
    // 已经补进 hub 的孤儿页要保持链接：否则补链后它不再是孤儿，下一轮又会把链接删掉，
    // 形成「补链 → 不再是孤儿 → 删链 → 又是孤儿」的震荡，--check 永远报 orphans。
    const previous = [...current.matchAll(/<a\s+href="([^"]+)"/gi)].map(m => m[1]);
    previous.forEach(href => {
      if (byHref.has(href)) return;
      let compare;
      try { compare = comparePath(new URL(href, baseUrl).pathname); } catch (err) { return; }
      if (noindexPaths.has(compare)) return;
      const match = pages.find(page => page.compare === compare);
      if (!match) return;
      byHref.set(href, { href, title: match.title });
    });
    const entries = [...byHref.values()].sort((a, b) => a.href.localeCompare(b.href));
    const block = renderOrphanBlock(entries);
    if (current !== block) {
      report.orphansLinked = entries.length;
      report.issues.push('orphans');
      if (opts.write) { fs.writeFileSync(hubFile, ensureOrphanBlock(hubHtml, block), 'utf8'); anyFileChanged = true; }
    }
  }

  report.changed = anyFileChanged;
  return report;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.write && !opts.check) opts.check = true;
  const report = runAutoFix(opts);
  console.log(JSON.stringify(report, null, 2));
  if (report.error) console.error('[seo-auto-fix] ' + report.error);
  if (report.ok === false || (opts.check && report.issues.length)) process.exit(1);
}

module.exports = {
  parseArgs,
  walk,
  fileForUrl,
  comparePath,
  ensureCanonical,
  ensureHreflang,
  ensureJsonLdWebPage,
  ensureSitemapAlternates,
  uniqueExistingCandidate,
  resolveInboundPath,
  findOrphans,
  renderOrphanBlock,
  ensureOrphanBlock,
  runAutoFix,
};

if (require.main === module) main();
