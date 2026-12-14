/**
 * domain-sale.js · 域名售卖展示脚本（单源：packages/site-sdk/src/）
 * ---------------------------------------------------------------
 * 职责：
 *   1. 页脚「域名转让」按钮：按管理端开关显示，点击弹出邮件联系弹窗。
 *   2. 域名售卖专区：把管理端配置的在售域名渲染成卡片列表。
 * 数据来源：GET https://api.xuyiheng.com/api/v1/public/domain-sale?domain=<当前站点域名>
 *   - 开关关闭或无配置：不显示任何售卖 UI（零 DOM 变更）。
 *   - 展示文案只用用户语言，不暴露内部实现。
 * 分发：packages/site-sdk/sync.js 的 WEB_SDKS → 各站 assets/js/。
 */
(function () {
  'use strict';

  var API = 'https://api.xuyiheng.com/api/v1/public/domain-sale';
  var STYLE_ID = 'ds-style';
  var MODAL_ID = 'ds-modal';
  var BTN_ID = 'ds-footer-btn';
  var ZONE_ID = 'ds-zone';
  var site = '';
  try {
    var cfgNode = document.getElementById('site-shell-config');
    if (cfgNode) {
      var cfg = JSON.parse(cfgNode.textContent || cfgNode.innerText || '{}');
      site = cfg.domain || '';
    }
  } catch (e) { /* 无站点配置时用 hostname 兜底 */ }
  if (!site) site = location.hostname.replace(/^www\./, '');

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var css = '' +
      '.ds-btn{display:inline-flex;align-items:center;gap:.35em;padding:.3em .7em;' +
      'border:1px solid var(--color-border,#d0d7de);border-radius:999px;background:transparent;' +
      'color:var(--color-accent,#2563eb);font:inherit;font-size:.85rem;cursor:pointer;' +
      'text-decoration:none;transition:background .15s,border-color .15s;}' +
      '.ds-btn:hover{background:var(--color-accent-soft,rgba(37,99,235,.08));border-color:var(--color-accent,#2563eb);}' +
      '.ds-mask{position:fixed;inset:0;z-index:9999;display:none;align-items:center;justify-content:center;' +
      'padding:1.25rem;background:rgba(15,23,42,.5);}' +
      '.ds-mask.is-open{display:flex;}' +
      '.ds-card{position:relative;max-width:26rem;width:100%;padding:1.5rem;border-radius:14px;' +
      'background:var(--color-surface,#fff);color:var(--color-text,#1a1a1a);' +
      'box-shadow:0 18px 48px rgba(0,0,0,.24);line-height:1.65;}' +
      '.ds-card h2{margin:0 0 .5rem;font-size:1.15rem;}' +
      '.ds-card p{margin:.4rem 0;font-size:.95rem;}' +
      '.ds-card a{color:var(--color-accent,#2563eb);word-break:break-all;}' +
      '.ds-close{position:absolute;top:.6rem;right:.8rem;border:0;background:transparent;' +
      'font-size:1.4rem;line-height:1;cursor:pointer;color:inherit;}' +
      '.ds-zone{display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:1rem;}' +
      '.ds-card-item{display:flex;flex-direction:column;gap:.4rem;padding:1rem;' +
      'border:1px solid var(--color-border,#e2e8f0);border-radius:12px;' +
      'background:var(--color-surface,#fff);color:var(--color-text,#1a1a1a);text-decoration:none;}' +
      '.ds-card-item:hover{border-color:var(--color-accent,#2563eb);}' +
      '.ds-card-item strong{font-size:1.05rem;}' +
      '.ds-card-item em{font-style:normal;font-size:.88rem;color:var(--color-muted-text,#64748b);}' +
      '.ds-card-item span{margin-top:auto;font-size:.88rem;color:var(--color-accent,#2563eb);}' +
      '.ds-empty{grid-column:1/-1;color:var(--color-muted-text,#64748b);font-size:.92rem;}';
    var s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = css;
    document.head.appendChild(s);
  }

  function buildModal(email) {
    var mask = document.createElement('div');
    mask.id = MODAL_ID;
    mask.className = 'ds-mask';
    mask.setAttribute('role', 'dialog');
    mask.setAttribute('aria-modal', 'true');
    mask.setAttribute('aria-label', '域名转让咨询');
    mask.innerHTML = '<div class="ds-card">' +
      '<button type="button" class="ds-close" data-ds-close aria-label="关闭">×</button>' +
      '<h2>域名转让咨询</h2>' +
      '<p>本站域名可转让。如需购买或了解详情，请通过邮件联系：</p>' +
      '<p><a href="mailto:' + esc(email) + '">' + esc(email) + '</a></p>' +
      '</div>';
    mask.addEventListener('click', function (e) {
      if (e.target === mask || e.target.closest('[data-ds-close]')) closeModal();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeModal();
    });
    document.body.appendChild(mask);
    return mask;
  }

  function closeModal() {
    var mask = document.getElementById(MODAL_ID);
    if (mask) mask.classList.remove('is-open');
  }

  function openModal() {
    var mask = document.getElementById(MODAL_ID);
    if (mask) mask.classList.add('is-open');
  }

  function addFooterButton(email) {
    if (document.getElementById(BTN_ID)) return;
    var footer = document.getElementById('site-shell-footer') || document.querySelector('footer');
    if (!footer) return;
    var nav = footer.querySelector('.ss-bottom nav') || footer.querySelector('nav');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = BTN_ID;
    btn.className = 'ds-btn';
    btn.textContent = '域名转让';
    btn.addEventListener('click', openModal);
    if (nav) nav.insertBefore(btn, nav.firstChild);
    else footer.appendChild(btn);
    buildModal(email);
  }

  function renderZones(domains) {
    var hosts = document.querySelectorAll('[data-domain-sale]');
    if (!hosts.length) return;
    var html = '<div class="ds-zone">';
    if (!domains.length) {
      html += '<p class="ds-empty">暂无在售域名。</p>';
    } else {
      domains.forEach(function (d) {
        html += '<a class="ds-card-item" href="' + esc(d.url) + '" target="_blank" rel="noopener sponsored">' +
          '<strong>' + esc(d.domain) + '</strong>' +
          (d.summary ? '<em>' + esc(d.summary) + '</em>' : '') +
          '<span>查看并购买 →</span>' +
          '</a>';
      });
    }
    html += '</div>';
    Array.prototype.forEach.call(hosts, function (h) { h.innerHTML = html; });
  }

  function apply(data) {
    if (!data || data.enabled !== true) return;
    injectStyle();
    addFooterButton(data.email || '');
    renderZones(Array.isArray(data.domains) ? data.domains : []);
  }

  function load() {
    try {
      fetch(API + '?domain=' + encodeURIComponent(site), { credentials: 'omit' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { apply(j && j.data); })
        .catch(function () { /* 取不到配置则不展示任何售卖 UI */ });
    } catch (e) { /* 老浏览器无 fetch：静默降级 */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', load);
  } else {
    load();
  }
})();
