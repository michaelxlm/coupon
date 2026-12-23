#!/usr/bin/env node
'use strict';

/**
 * 静态站 SEO 自动提交通知（静态构建单源）
 * @file emit-seo-changes.js
 * @description
 *   在静态站部署管线最后一步调用：从最终 sitemap 与 git diff 得出本轮真正变化的 URL，
 *   POST 到 main-api 的公开 SEO 提交端点，由中台自动执行入队 + IndexNow + 百度推送 + sitemap ping。
 *
 *   设计纪律：
 *     - 只读 sitemap.xml / git 元数据，不改任何构建产物；
 *     - 变化 URL 采用「sitemap 新增项 ∪ 本轮变更的 HTML 映射项」，不用 lastmod 全量重推；
 *     - 无 token 或通知失败均 fail-open（只打印 JSON + 警告），绝不阻断静态站部署；
 *     - 源码在 packages/static-build-kit/src，站点 scripts/ 副本由 sync-build.js --add 显式分发。
 *
 * 用法：
 *   node scripts/emit-seo-changes.js --site-key=color-tool --base-url=https://2002cs.com
 *   node scripts/emit-seo-changes.js --site-key=visitor --base-url=https://fangkelianmeng.com --dry-run
 *
 * 环境变量：
 *   SEO_SUBMISSION_TOKEN     必填，x-collector-key 共享密钥；缺失则跳过通知
 *   SEO_SUBMISSION_API_URL   可选，默认 https://api.xuyiheng.com/api/v1/public/seo/submit
 *   GITHUB_SHA               可选，随请求带上触发 commit，便于回记
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DEFAULT_API_URL = 'https://api.xuyiheng.com/api/v1/public/seo/submit';

function parseArgs(argv) {
  const opts = {
    root: process.cwd(),
    sitemap: 'sitemap.xml',
    siteKey: '',
    baseUrl: '',
    apiUrl: process.env.SEO_SUBMISSION_API_URL || DEFAULT_API_URL,
    token: process.env.SEO_SUBMISSION_TOKEN || '',
    source: 'static-deploy',
    commit: process.env.GITHUB_SHA || '',
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      opts.dryRun = true;
      continue;
    }
    if (!arg.startsWith('--')) continue;
    const raw = arg.slice(2);
    const eq = raw.indexOf('=');
    const rawKey = eq >= 0 ? raw.slice(0, eq) : raw;
    let value = eq >= 0 ? raw.slice(eq + 1) : undefined;
    if (value === undefined) {
      i += 1;
      value = argv[i] || '';
    }
    const key = rawKey.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    opts[key] = value;
  }
  return opts;
}

function decodeXml(text) {
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

function canonicalUrl(value, baseUrl) {
  const raw = String(value).trim();
  const resolved = baseUrl
    ? new URL(raw, String(baseUrl).replace(/\/?$/, '/'))
    : new URL(raw);
  // 保留 sitemap 中的尾部斜杠：目录型 canonical（/en/）与无斜杠地址可能不是同一资源。
  return resolved.toString();
}

function readSitemapLocs(root, sitemapRel) {
  const file = path.resolve(root, sitemapRel);
  if (!fs.existsSync(file)) return [];
  const xml = fs.readFileSync(file, 'utf8');
  const out = [];
  const re = /<loc>\s*([\s\S]*?)\s*<\/loc>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const value = decodeXml(m[1]).trim();
    if (value) out.push(canonicalUrl(value));
  }
  return out;
}

function gitText(root, args) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (err) {
    return '';
  }
}

function readBaselineSitemap(root, sitemapRel) {
  const rel = path.relative(root, path.resolve(root, sitemapRel)).replace(/\\/g, '/');
  return gitText(root, ['show', `HEAD:${rel}`]);
}

function htmlUrlCandidates(relPath, baseUrl) {
  const rel = String(relPath).trim().replace(/^"|"$/g, '').replace(/\\/g, '/');
  if (!rel) return [];
  const base = String(baseUrl || '').replace(/\/?$/, '/');
  const out = [canonicalUrl(rel, base)];
  if (rel === 'index.html') out.push(canonicalUrl('./', base));
  if (rel.endsWith('/index.html')) out.push(canonicalUrl(rel.slice(0, -'index.html'.length), base));
  return out;
}

function collectChangedUrls(opts, currentLocs = [], baselineXml = '', diffOutput = '') {
  const baseUrl = opts.baseUrl;
  if (!baseUrl) return [];
  const current = new Set(currentLocs.map(u => canonicalUrl(u, baseUrl)));
  const baseline = new Set();
  const locRe = /<loc>\s*([\s\S]*?)\s*<\/loc>/g;
  let m;
  while ((m = locRe.exec(baselineXml || '')) !== null) {
    const value = decodeXml(m[1]).trim();
    if (value) baseline.add(canonicalUrl(value, baseUrl));
  }

  const changed = new Set();
  current.forEach(url => {
    if (!baseline.has(url)) changed.add(url);
  });

  String(diffOutput || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /\.(?:html|htm)$/i.test(line))
    .forEach(line => {
      const candidates = htmlUrlCandidates(line, baseUrl);
      const matched = candidates.find(c => current.has(c));
      changed.add(matched || candidates[0]);
    });

  return Array.from(changed).filter(Boolean).sort();
}

function buildPayload(opts, urls) {
  return {
    siteKey: opts.siteKey,
    urls,
    source: opts.source,
    commit: opts.commit,
    generatedAt: new Date().toISOString(),
  };
}

async function postPayload(opts, payload) {
  if (opts.dryRun) return { ok: true, skipped: 'dry-run', urls: payload.urls.length };
  if (!opts.token) return { ok: true, skipped: 'no-token', urls: payload.urls.length };
  try {
    const res = await fetch(opts.apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-collector-key': opts.token,
      },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch (err) { body = text.slice(0, 300); }
    if (!res.ok || (body && typeof body === 'object' && body.code !== 0)) {
      return { ok: false, status: res.status, response: body, urls: payload.urls.length };
    }
    return { ok: true, status: res.status, response: body, urls: payload.urls.length };
  } catch (err) {
    return { ok: false, error: err.message, urls: payload.urls.length };
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.siteKey || !opts.baseUrl) {
    console.log(JSON.stringify({ ok: false, error: '缺少 --site-key 或 --base-url' }, null, 2));
    return;
  }

  const currentLocs = readSitemapLocs(opts.root, opts.sitemap);
  const baselineXml = readBaselineSitemap(opts.root, opts.sitemap);
  const diffOutput = gitText(opts.root, ['diff', '--name-only', 'HEAD', '--', '*.html', '*.htm']);
  const urls = collectChangedUrls(opts, currentLocs, baselineXml, diffOutput);
  const payload = buildPayload(opts, urls);
  const result = await postPayload(opts, payload);

  console.log(JSON.stringify({
    ok: result.ok,
    siteKey: opts.siteKey,
    changed: urls.length,
    urls,
    dryRun: opts.dryRun,
    notification: result,
  }, null, 2));

  if (!result.ok) {
    console.warn(`[emit-seo-changes] SEO 自动提交通知失败（不影响部署）: ${JSON.stringify(result)}`);
  }
}

module.exports = {
  DEFAULT_API_URL,
  parseArgs,
  canonicalUrl,
  readSitemapLocs,
  htmlUrlCandidates,
  collectChangedUrls,
  buildPayload,
  postPayload,
};

if (require.main === module) {
  main().catch(err => {
    console.warn(`[emit-seo-changes] 未预期错误（不影响部署）: ${err.message}`);
  });
}
