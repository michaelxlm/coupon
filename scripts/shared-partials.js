'use strict';
/* ==========================================================================
   main-api/shared/partials/index.js · 跨站公共 HTML 片段单一事实源（WO-85 · 阶段一）
   @file main-api/shared/partials/index.js
   @description 构建渲染型静态站（notes / history / zangeng / coupon …）的
     header / footer / ad-slot 公共片段的「唯一实现」。各站过去各自在 build.js 里
     复制了一份几乎相同的 renderHeader / renderFooter / 广告位标记，形成实现漂移。
     本模块把这些收敛为单源：编辑此文件 → node main-api/scripts/sync-partials.js
     → 覆盖各站本地副本 <site>/scripts/shared-partials.js → 各站 build 重新生成时同步生效。

   用法（各站 build.js，纯构建期 Node，零依赖）：
     const P = require('./shared-partials');
     function renderHeader(site, page, links) { return P.renderHeader(site, page, links, opts); }
     function renderFooter(site, links)       { return P.renderFooter(site, links, opts); }
     const ad = '\n  ' + P.renderAdSlotSection('inline');   // 注入位置逻辑仍留在各站

   约定：
     - opts 全部可选，默认值复现 notes / history 的既有输出（保证接入站零回归）。
     - 转义只在被渲染数据处进行（escapeHtml 文本 / escapeAttr 属性），模板骨架不转义。
     - 各站为独立 git 仓库，故 shared 源以「构建期本地副本」形式落地（同 design-tokens.css 机制）。
   ========================================================================== */

/* --------------------------------- 转义 --------------------------------- */
function escapeHtml(input) {
  return String(input == null ? '' : input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
function escapeAttr(input) {
  return escapeHtml(input).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ------------------------- 主题契约（WO-197 · 七站统一） ------------------------- */
/**
 * 七站的主题键（mrx_theme）与三态（auto / light / dark）早已统一，本段再把
 * 「首屏防闪烁脚本」与「切换控件标记」也收敛为单一写法，避免各站自定 auto 判定。
 *
 * - renderThemeBoot()：必须先把三态偏好**解析成 light / dark** 再落 data-theme。
 *   直接把 localStorage 原值写进 data-theme 的旧写法有真实缺陷：新访客默认态就是
 *   auto，于是首屏落 data-theme="auto" 命中不了任何 CSS 选择器（CSS 只认 light/dark），
 *   暗色系统用户每帧先看到亮色、等运行期 JS 再翻色 —— 等于 auto 跟随系统在首屏失效。
 * - renderThemeToggle()：控件骨架，全站统一 class="theme-toggle"（三态线性 SVG 由运行期
 *   JS 按「模式」写入图标容器，静态默认给 auto 态，保证无 JS 时观感与默认态一致）。
 *
 * legacy 参数：各站历史主题键不同（notes 系 __theme；visitor / color-tool 系 theme
 * 与 cs-color-tool:theme），只迁移不回迁；localStorage 按域隔离，各站只需读自己的旧键，
 * 因此旧键清单允许不同，脚本结构必须一致（由 check-theme-contract.js 断言）。
 */
const THEME_KEY = 'mrx_theme';
const THEME_MODES = ['auto', 'light', 'dark'];
const THEME_ICON = {
  auto: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8"></circle><path d="M12 4a8 8 0 0 0 0 16"></path></svg>',
  light: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"></path></svg>',
  dark: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 15.5A8 8 0 1 1 8.5 4a6.5 6.5 0 0 0 11.5 11.5Z"></path></svg>'
};
const NAV_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"></path></svg>';
const THEME_LABEL = { auto: '自动', light: '亮色', dark: '暗色' };

/** 首屏主题预置脚本（含旧键迁移 + auto 解析），输出单行 <script> */
function renderThemeBoot(opts) {
  const o = opts || {};
  const legacy = (Array.isArray(o.legacy) ? o.legacy : []).filter((k) => k && k !== THEME_KEY);
  return '<script>(function(){try{function m(q){return !!(window.matchMedia&&window.matchMedia(q).matches);}'
    + 'var k="' + THEME_KEY + '",t=localStorage.getItem(k);'
    + 'if(t!=="auto"&&t!=="light"&&t!=="dark"){var o=' + JSON.stringify(legacy) + ';'
    + 'for(var i=0;i<o.length;i++){var v=localStorage.getItem(o[i]);if(v==="light"||v==="dark"){t=v;break;}}}'
    + 'if(t!=="light"&&t!=="dark"){t=m("(prefers-color-scheme: dark)")?"dark":m("(prefers-color-scheme: light)")?"light"'
    + ':(document.documentElement.getAttribute("data-theme-default")==="dark"?"dark":"light");}'
    + 'document.documentElement.setAttribute("data-theme",t);}catch(e){}})();</script>';
}

/**
 * 主题切换控件标记
 * @param {Object} [opts] - { extraClass: 'icon-btn', id: 'themeToggle', label: '切换主题', wrapIcon: false }
 *   id 传 false 则不输出 id（页面可能存在多处控件时）
 *   wrapIcon：aiWeb / color-tool 的运行期 JS 往 .theme-toggle-icon 容器写图标
 *     （写 btn.textContent 会把容器子节点换掉，两者不能混用），此处相应包一层 span
 */
function renderThemeToggle(opts) {
  const o = opts || {};
  const cls = ['theme-toggle', o.extraClass].filter(Boolean).join(' ');
  const id = o.id === false ? '' : ` id="${escapeAttr(o.id || 'themeToggle')}"`;
  const label = o.label || '切换主题';
  const inner = o.wrapIcon
    ? `<span class="theme-toggle-icon" data-theme-icon="auto">${THEME_ICON.auto}</span>`
    : THEME_ICON.auto;
  return `<button class="${cls}"${id} data-theme-icon="auto" type="button" aria-label="${escapeAttr(label)}" title="${escapeAttr(label)}">${inner}</button>`;
}

/* ------------------------------ 顶部推广条 ------------------------------ */
/**
 * @param {Object} links - { global: [{ position, label, url }] }
 * @param {Object} [opts] - { multiline: true }  false 则压成单行（zangeng 风格）
 */
function renderPromoStrip(links, opts) {
  const o = opts || {};
  const multiline = o.multiline !== false;
  const top = ((links || {}).global || []).filter(l => l.position === 'top')[0];
  if (!top) return '';
  const attrs = `data-track="cta_click" data-track-props='{"pos":"top-strip","target":"${escapeAttr(top.url)}"}'`;
  if (multiline) {
    return `<div class="promo-strip">
  <div class="container">
    <span class="label">${escapeHtml(top.label)}</span>
    <a class="btn btn-primary btn-sm" href="${escapeAttr(top.url)}" ${attrs}>去看看</a>
  </div>
</div>`;
  }
  return `<div class="promo-strip"><div class="container"><span class="label">${escapeHtml(top.label)}</span><a class="btn btn-primary btn-sm" href="${escapeAttr(top.url)}" ${attrs}>去看看</a></div></div>`;
}

/* --------------------------------- 头部 --------------------------------- */
/**
 * @param {Object} site - 站点配置（site_name/logo_text/nav/cta ...）
 * @param {Object} page - 当前页配置（page.nav 用于高亮）
 * @param {Object} links - 全局链接（用于推广条）
 * @param {Object} [opts] - { navInline=false, promoMultiline=true, navAriaCurrent=false }
 *   navAriaCurrent=true 时，当前项额外输出 aria-current="page"（coupon）。
 *   nav 项如带 external:true → 追加 target="_blank" rel="noopener"。
 */
function renderHeader(site, page, links, opts) {
  const o = Object.assign({
    navInline: false,
    navAriaCurrent: false,
  }, opts || {});
  const navInline = o.navInline === true;
  const nav = (site.nav || []).map(n => {
    const isActive = !!(page && page.nav && n.url === page.nav);
    const cls = 'nav-link' + (isActive ? ' is-active' : '');
    let extra = '';
    if (isActive && o.navAriaCurrent) extra += ' aria-current="page"';
    if (n.external) extra += ' target="_blank" rel="noopener"';
    return `<a class="${cls}" href="${escapeAttr(n.url)}"${extra}>${escapeHtml(n.label)}</a>`;
  }).join('\n      ');

  const promo = renderPromoStrip(links, { multiline: o.promoMultiline !== false });
  const navBlock = navInline
    ? `<nav class="nav" id="primaryNav" aria-label="主导航">${nav}</nav>`
    : `<nav class="nav" id="primaryNav" aria-label="主导航">
      ${nav}
    </nav>`;

  return `${promo}
<header class="site-header">
  <div class="container header-inner">
    <a class="brand" href="/" aria-label="${escapeAttr(site.site_name)} 首页">
      <span class="brand-mark">${escapeHtml(site.logo_text || site.short_name || '')}</span>
      <span class="brand-text">${escapeHtml(site.site_name)}</span>
    </a>
    ${navBlock}
    <div class="header-actions">
      ${renderThemeToggle({ extraClass: 'icon-btn' })}
      <button class="icon-btn nav-toggle" id="navToggle" type="button" aria-label="展开菜单" aria-expanded="false">${NAV_ICON}</button>
    </div>
  </div>
</header>`;
}

/* ------------------------------ 跨站推荐（单一源） ------------------------------ */
/** 所有站点 footer「更多站点」列统一数据，改此处即全站同步。
 *  口径（2026-11-03 定）：跨站裸链统一带 ?src=hub，与归因字典里的「九站互推」渠道对齐
 *  （main-api/app/utils/channelSrcHelper.js: hub: '九站互推'）。不带 hub 的页脚互推会全部落到
 *  未归因，这条渠道等于白做。本站条目在渲染时按域名自我排除、不会出现在自己页脚里，
 *  因此给全部 9 条加参不会造成任何站把自己 hub 化（那会污染 canonical，
 *  check-tracker-consistency.js 的 B1 自检会报）。
 *  历史教训：该参数一度只在各站本地副本里手改、没回写本单源，两边轮流覆盖导致
 *  sync-partials / sync-more-sites 两道守卫长期报漂移。改清单只改这里，然后：
 *  node scripts/sync-partials.js → node scripts/sync-more-sites.js --write → 各站重新发布。 */
const SISTER_SITES = [
  { label: '明先生日常 · xuliming.com', url: 'https://xuliming.com/?src=hub' },
  { label: 'cs调色盘 · 2002cs.com', url: 'https://2002cs.com/?src=hub' },
  { label: '访客小站 · fangkelianmeng.com', url: 'https://fangkelianmeng.com/?src=hub' },
  { label: '小满美图 · img.fangkelianmeng.com', url: 'https://img.fangkelianmeng.com/?src=hub' },
  { label: '小满手记 · zangeng.com', url: 'https://zangeng.com/?src=hub' },
  { label: '实测手记 · 585.ink', url: 'https://585.ink/?src=hub' },
  { label: '年表拾遗 · 20101115.com', url: 'https://20101115.com/?src=hub' },
  { label: '小满券仓 · coupon.zangeng.com', url: 'https://coupon.zangeng.com/?src=hub' },
  { label: '一珩成长笔记 · xuyiheng.com', url: 'https://xuyiheng.com/?src=hub' },
];

/** 单列超过此数量时自动分两列，控制底部区域高度 */
const SPLIT_THRESHOLD = 10;

/* --------------------------------- 页脚 --------------------------------- */
/**
 * 统一 3 栏页脚：网站介绍(含联系) | 站点导航 | 更多站点
 * 底层：© 年份 + 备案号
 *
 * @param {Object} site - 站点配置（site_name/footer_nav/contact/social/slogan/disclaimer/icp ...）
 * @param {Object} links - 全局链接（position=footer 追加到底部链接）
 * @param {Object} [opts] - {
 *   showSocial=true,         品牌区是否渲染 social 行
 *   showFooterLinks=true,    底部是否追加 links.global[position=footer]
 *   footerAdSlot=null,       传入 position 则在底部栏前插入广告位容器
 * }
 */
function renderFooter(site, links, opts) {
  const o = Object.assign({
    showSocial: true,
    showFooterLinks: true,
  }, opts || {});

  const year = new Date().getFullYear();
  const since = site.since_year || year;
  const yearText = since === year ? String(year) : `${since} - ${year}`;
  const c = site.contact || {};

  // 站点导航列：取 footer_nav 第一项（title 不限，统一渲染为「导航」）
  const navCol = (site.footer_nav || [])[0];
  const navItems = (navCol && navCol.links || []);
  const navLinks = navItems.map(l =>
    `<li><a href="${escapeAttr(l.url)}"${l.external ? ' target="_blank" rel="noopener"' : ''}>${escapeHtml(l.label)}</a></li>`
  ).join('\n          ');
  const navSplit = navItems.length >= 6 ? ' is-split' : '';

  // 更多站点列：统一使用 SISTER_SITES，排除本站域名
  const selfDomain = (site.domain || '').replace(/^www\./, '');
  const sisterItems = SISTER_SITES
    .filter(s => {
      try { return new URL(s.url).hostname.replace(/^www\./, '') !== selfDomain; } catch (e) { return true; }
    });
  const sisterLinks = sisterItems
    .map(s => `<li><a href="${escapeAttr(s.url)}" target="_blank" rel="noopener">${escapeHtml(s.label)}</a></li>`)
    .join('\n          ');
  const sisterSplit = sisterItems.length >= 6 ? ' is-split' : '';
  // 联系信息（内联到品牌列）
  const contactInline = `
        <div class="footer-contact">
          <h4>联系</h4>
          <ul>
            ${c.email ? `<li><a href="mailto:${escapeAttr(c.email)}">${escapeHtml(c.email)}</a></li>` : ''}
            ${c.feedback_url ? `<li><a href="${escapeAttr(c.feedback_url)}" target="_blank" rel="noopener">反馈 / 其他</a></li>` : ''}
          </ul>
        </div>`;

  const social = o.showSocial
    ? (site.social || []).filter(s => s.url).map(s =>
      `<a href="${escapeAttr(s.url)}" target="_blank" rel="noopener">${escapeHtml(s.name)}</a>`)
      .join(' · ')
    : '';

  const footerLinks = o.showFooterLinks
    ? (((links || {}).global) || []).filter(l => l.position === 'footer').map(l =>
      `<a href="${escapeAttr(l.url)}">${escapeHtml(l.label)}</a>`)
      .join('\n      ')
    : '';

  const footerAd = o.footerAdSlot
    ? `\n    <div class="container">${renderAdSlot(o.footerAdSlot === true ? 'footer' : o.footerAdSlot)}</div>`
    : '';

  return `<footer class="site-footer">
  <div class="container">
    <div class="footer-grid">
      <div class="footer-brand">
        <a class="brand" href="/">
          <span class="brand-mark">${escapeHtml(site.logo_text || site.short_name || '')}</span>
          <span class="brand-text">${escapeHtml(site.site_name)}</span>
        </a>
        <p>${escapeHtml(site.slogan || '')}</p>
        ${social ? `<p class="footer-social">${social}</p>` : ''}
        ${contactInline}
      </div>
      <div class="footer-col">
        <h4>导航</h4>
        <ul class="${navSplit.trim()}">
          ${navLinks}
        </ul>
      </div>
      <div class="footer-col">
        <h4>更多站点</h4>
        <ul class="${sisterSplit.trim()}">
          ${sisterLinks}
        </ul>
      </div>
    </div>${footerAd}
    <div class="container footer-bottom">
      <span>© ${yearText} ${escapeHtml(site.site_name)}${site.disclaimer ? ' · ' + escapeHtml(site.disclaimer) : ''}</span>
      <div class="footer-links">
        <a href="/sitemap.xml">站点地图</a>
        <a href="/about.html">关于</a>
        ${site.icp ? `<a href="${escapeAttr(site.icp_url || 'https://beian.miit.gov.cn/')}" target="_blank" rel="noopener">${escapeHtml(site.icp)}</a>` : ''}
        ${footerLinks}
      </div>
    </div>
  </div>
</footer>`;
}

/* -------------------------------- 广告位 -------------------------------- */
/**
 * 广告位占位（裸元素）：<div class="ad-slot" data-ad-slot="inline"></div>
 * @param position
 * @param opts
 */
function renderAdSlot(position, opts) {
  const cls = (opts && opts.cls) ? `ad-slot ${opts.cls}` : 'ad-slot';
  return `<div class="${cls}" data-ad-slot="${escapeAttr(position)}"></div>`;
}

/**
 * 美图位占位（裸元素，参考优惠券位同构）：<div class="img-slot" data-img-slot="strip"></div>
 * 运行时由自托管 img-slot.js 扫描渲染（数据源 /api/v1/front/antucao/image/sample）
 * @param position
 * @param opts
 */
function renderImgSlot(position, opts) {
  const cls = (opts && opts.cls) ? `img-slot ${opts.cls}` : 'img-slot';
  return `<div class="${cls}" data-img-slot="${escapeAttr(position)}"></div>`;
}

/**
 * 广告位整节（含 section + container 约束到内容宽度）
 * @param position
 * @param opts
 */
function renderAdSlotSection(position, opts) {
  const type = opts && opts.type;
  const slot = type === 'coupon'
    ? `<div class="coupon-slot" data-coupon-slot="${escapeAttr(position)}"></div>`
    : type === 'img'
      ? renderImgSlot(position, opts)
      : renderAdSlot(position, opts);
  return `<section class="section-sm"><div class="container">${slot}</div></section>`;
}

/**
 * JSON-LD 结构化数据 script（M4 方案A · WO-229）
 * @description 把已采纳的 schema.org ld（对象或数组）渲染成 <script type="application/ld+json">。
 *   对内容做 </script> 转义，避免 LD 文本意外闭合 script 标签（XSS 防护）。
 *   入参为空/非对象时返回空串（fail-soft，构建期无建议则不注入）。
 * @param {Object|Array<Object>} ld
 * @return {String}
 */
function renderJsonLd(ld) {
  if (!ld || (typeof ld !== 'object')) return '';
  const json = JSON.stringify(ld).replace(/</g, '\\u003c');
  return `<script type="application/ld+json">${json}</script>`;
}

module.exports = {
  escapeHtml,
  escapeAttr,
  renderJsonLd,
  THEME_KEY,
  THEME_MODES,
  THEME_ICON,
  THEME_LABEL,
  renderThemeBoot,
  renderThemeToggle,
  renderPromoStrip,
  renderHeader,
  renderFooter,
  renderAdSlot,
  renderImgSlot,
  renderAdSlotSection,
  SISTER_SITES,
  SPLIT_THRESHOLD,
};
