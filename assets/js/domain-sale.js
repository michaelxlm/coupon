/**
 * domain-sale.js · 当前网站转让入口（单源：packages/site-sdk/src/）
 * ---------------------------------------------------------------
 * 职责：按管理端开关在页脚显示「网站转让」按钮；点击弹出联系提示，
 *       展示当前网站的联系邮箱，点击邮箱才打开邮件客户端。
 * 数据：GET https://api.xuyiheng.com/api/v1/public/domain-sale?domain=<当前站点域名>
 *   - 返回 { enabled, email, name }；关闭、缺邮箱或取不到配置时不插入任何 UI。
 *   - 在售域名清单不属于本脚本，见 aiWeb 的独立推荐页。
 * 分发：packages/site-sdk/sync.js 的 WEB_SDKS → 各站 assets/js/。
 */
(function () {
  'use strict';

  var API = 'https://api.xuyiheng.com/api/v1/public/domain-sale';
  var STYLE_ID = 'site-sale-style';
  var BTN_ID = 'site-sale-footer-btn';
  var PANEL_ID = 'site-sale-panel';

  function siteDomain() {
    var node = document.getElementById('site-shell-config');
    if (node) {
      try {
        var cfg = JSON.parse(node.textContent || node.innerText || '{}');
        if (cfg.domain) return String(cfg.domain);
      } catch (e) { /* 配置异常时用 hostname 兜底 */ }
    }
    return String(location.hostname || '').replace(/^www\./, '');
  }

  function mailto(email, name, site) {
    var label = name || site || '本站';
    var subject = '网站转让咨询 - ' + label;
    var body = '您好，我想了解' + label + '的转让事宜，请告知详情。';
    return 'mailto:' + email + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  }

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent =
      '.ss-sale-btn{display:inline-flex;align-items:center;padding:.3em .7em;' +
      'border:1px solid var(--color-border,var(--ss-line,#d0d7de));border-radius:999px;' +
      'background:transparent;color:var(--color-accent,var(--ss-brand,#2563eb));' +
      'font:inherit;font-size:.85rem;line-height:1.4;cursor:pointer;' +
      'transition:background .15s,border-color .15s;}' +
      '.ss-sale-btn:hover{background:var(--color-accent-soft,rgba(37,99,235,.08));' +
      'border-color:var(--color-accent,var(--ss-brand,#2563eb));}' +
      '.site-sale-mask{position:fixed;inset:0;z-index:var(--z-modal,1050);display:flex;' +
      'align-items:center;justify-content:center;padding:20px;background:rgba(15,23,42,.55);}' +
      '.site-sale-dialog{box-sizing:border-box;max-width:420px;width:100%;padding:24px;border-radius:16px;' +
      'background:var(--ss-surface,#fff);color:var(--ss-fg,#0f172a);' +
      'box-shadow:0 18px 60px rgba(0,0,0,.28);font:inherit;}' +
      '.site-sale-dialog h3{margin:0 0 12px;font-size:1.2rem;}' +
      '.site-sale-dialog p{margin:0 0 10px;line-height:1.7;}' +
      '.site-sale-dialog a{color:var(--ss-brand,#2563eb);word-break:break-all;}' +
      '.site-sale-dialog button{margin-top:12px;padding:.45em .9em;' +
      'border:1px solid var(--ss-line,#d0d7de);border-radius:999px;' +
      'background:transparent;color:inherit;font:inherit;cursor:pointer;}';
    document.head.appendChild(style);
  }

  function onKey(e) {
    if (e.key === 'Escape' || e.keyCode === 27) closePanel();
  }

  function closePanel() {
    var panel = document.getElementById(PANEL_ID);
    if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
    document.removeEventListener('keydown', onKey);
  }

  function openPanel(email, name) {
    closePanel();
    var mask = document.createElement('div');
    mask.id = PANEL_ID;
    mask.className = 'site-sale-mask';
    mask.addEventListener('click', function (e) {
      if (e.target === mask) closePanel();
    });

    var dialog = document.createElement('div');
    dialog.className = 'site-sale-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'site-sale-title');

    var title = document.createElement('h3');
    title.id = 'site-sale-title';
    title.textContent = '网站转让';

    var lead = document.createElement('p');
    lead.textContent = '如有意受让本站，请联系：';
    var link = document.createElement('a');
    link.href = mailto(email, name, siteDomain());
    link.textContent = email;
    lead.appendChild(link);

    var tip = document.createElement('p');
    tip.textContent = '点击邮箱即可打开邮件应用。';

    var close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭';
    close.addEventListener('click', closePanel);

    dialog.appendChild(title);
    dialog.appendChild(lead);
    dialog.appendChild(tip);
    dialog.appendChild(close);
    mask.appendChild(dialog);
    document.body.appendChild(mask);
    document.addEventListener('keydown', onKey);
    close.focus();
  }

  function addButton(email, name) {
    if (!email || document.getElementById(BTN_ID)) return;
    var footer = document.getElementById('site-shell-footer') || document.querySelector('footer');
    if (!footer) return;
    var nav = footer.querySelector('.ss-bottom nav') || footer.querySelector('nav');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = BTN_ID;
    btn.className = 'ss-sale-btn';
    btn.textContent = '网站转让';
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.addEventListener('click', function () { openPanel(email, name); });
    if (nav) nav.insertBefore(btn, nav.firstChild);
    else footer.appendChild(btn);
  }

  function apply(data) {
    if (!data || data.enabled !== true || !data.email) return;
    injectStyle();
    addButton(data.email, data.name);
  }

  function load() {
    try {
      var domain = siteDomain();
      var cacheKey = 'domain-sale:' + domain;
      var cached = null;
      try { cached = sessionStorage.getItem(cacheKey); } catch (e) { /* 隐私模式禁用存储 */ }
      if (cached) {
        try { apply(JSON.parse(cached)); } catch (e) { /* 缓存损坏则重新拉取 */ }
        return;
      }
      fetch(API + '?domain=' + encodeURIComponent(domain), { credentials: 'omit' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (json) {
          var data = json && json.data;
          if (data && data.enabled === true && data.email) {
            try { sessionStorage.setItem(cacheKey, JSON.stringify(data)); } catch (e) {}
          }
          apply(data);
        })
        .catch(function () { /* 取不到配置则不展示任何转让 UI */ });
    } catch (e) { /* 老浏览器无 fetch：静默降级 */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', load);
  } else {
    load();
  }
})();
