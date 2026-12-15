/**
 * domain-sale.js · 当前网站转让入口（单源：packages/site-sdk/src/）
 * ---------------------------------------------------------------
 * 职责：按管理端开关在页脚显示「网站转让」入口，点击直接打开邮件客户端，
 *       收件人固定为当前网站在「网站管理」登记的联系邮箱。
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
      'border:1px solid var(--color-border,#d0d7de);border-radius:999px;' +
      'background:transparent;color:var(--color-accent,#2563eb);' +
      'font:inherit;font-size:.85rem;text-decoration:none;transition:background .15s,border-color .15s;}' +
      '.ss-sale-btn:hover{background:var(--color-accent-soft,rgba(37,99,235,.08));' +
      'border-color:var(--color-accent,#2563eb);}';
    document.head.appendChild(style);
  }

  function addButton(email, name) {
    if (!email || document.getElementById(BTN_ID)) return;
    var footer = document.getElementById('site-shell-footer') || document.querySelector('footer');
    if (!footer) return;
    var nav = footer.querySelector('.ss-bottom nav') || footer.querySelector('nav');
    var link = document.createElement('a');
    link.id = BTN_ID;
    link.className = 'ss-sale-btn';
    link.href = mailto(email, name, siteDomain());
    link.textContent = '网站转让';
    if (nav) nav.insertBefore(link, nav.firstChild);
    else footer.appendChild(link);
  }

  function apply(data) {
    if (!data || data.enabled !== true || !data.email) return;
    injectStyle();
    addButton(data.email, data.name);
  }

  function load() {
    try {
      fetch(API + '?domain=' + encodeURIComponent(siteDomain()), { credentials: 'omit' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (json) { apply(json && json.data); })
        .catch(function () { /* 取不到配置则不展示任何转让 UI */ });
    } catch (e) { /* 老浏览器无 fetch：静默降级 */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', load);
  } else {
    load();
  }
})();
