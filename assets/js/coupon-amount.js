'use strict';
/* ==========================================================================
   coupon-amount.js · 优惠券金额单位归一（券站前端 + 构建期共用的单一事实源）
   @file coupon/assets/js/coupon-amount.js（与 packages/static-build-kit/src/coupon-amount.js 同源）
   @description 券面额（couponDiscount）与使用门槛（couponQuota）在上游接口单位不统一：
     采集池（京东联盟 / 淘宝客自动同步）与手选池（Excel 导入）混存，
     同步入库时原样透传 —— 若把「分」当「元」渲染，页面会出现
     「立减¥9501 ¥498」这类 100× 虚高（2026-12-07 周度审计 P1-08）。

     判定思路（2026-12-07 复核后定稿，勿退回「按比例排序」的做法）：
       1) **比例判据不可用。** 「分」数据整体缩小 100 倍后与「元」数据在数值关系上
          完全同构，因此「面额占现价比例」对真实样本没有判别力。
          一旦按「现价更小优先」排序，每一行元数据都会被缩成 1/100
          （¥191 的手机券变 ¥1.91、¥19 的花生米变 ¥0.19），比不折算更糟。
       2) 因此只用**不随缩放改变符号的绝对关系**：
          · 券面额 ≤ 现价；
          · 有门槛时 券面额 ≤ 门槛（满 X 减 Y 必有 X ≥ Y）。
          满足即认为原值就是元，直接用（保住绝大多数正确数据）。
       3) **不要求「门槛 ≤ 现价」**：淘宝客的 price 是到手价（满 1999 减 1500 到手 338），
          门槛高于到手价是正常的跨店满减，不能据此判定单位错误。
       4) 只有原值「券面额 > 现价 ×2」且 ÷100 后不超过现价 ×2 才判为分；
          券后价允许券面额略高于到手价，门槛折算后若低于面额则丢弃，绝不臆造数字：
          · ¥199.9 商品 / 面额 3000 / 门槛 3199 → 满 31.99 减 30（审计 P1-08 主案例）；
          · ¥498 商品 / 面额 9501 / 无门槛 → 立减 ¥95.01。
       5) 现价量级荒谬（≥ ¥50000，如「¥87,999 的试用装」）→ 现价与面额一起折算。
       6) 折算后仍不自洽（数据本身矛盾）→ 保持原值；门槛低于面额时丢弃门槛
          （「满 1 减 1.88」对用户无意义，展示为「立减 ¥1.88」更诚实），绝不臆造数字。
       7) 手选池（isHandpick='1'）多数金额本就是元，显式短路不折算。
          但京东手选池实踩「面额 5790 / 现价 198」这类分值：仅当面额 > 现价
          且 ÷100 后自洽时才折算，避免把 57.9 元券渲染成 5790 元。

     幂等：归一结果再过一遍本函数必然原样返回（折算后 discount ≤ price，
     落入规则 2 的「原值即元」分支），因此前端与中台同时归一不会重复缩小。

   用法：
     浏览器：<script src="/assets/js/coupon-amount.js"></script> → window.CouponAmount
     Node  ：const A = require('./assets/js/coupon-amount.js');

   与中台 app/utils/couponAmount.js 同口径：两边独立维护但规则一致，
   改动任一侧都需同步另一侧（中台归一上线后前端可退回直读）。
   ========================================================================== */

(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CouponAmount = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /* 现价量级上限（元）：超过这个数只可能是「分」没折算。
     取 ¥50000：本站在售最高价的家电（中央空调 / 按摩椅）约 ¥3~4 万，仍在元口径内；
     而「¥87,999 的试用装」这类只可能是分。 */
  var PRICE_MAX_YUAN = 50000;

  /**
   * 业务硬约束（不随单位缩放改变符号，因此可用来判定单位）：
   *   券面额 ≤ 现价；有门槛时 券面额 ≤ 门槛。
   * @param {number} price - 现价
   * @param {number} discount - 券面额
   * @param {number} quota - 使用门槛（0 表示无门槛）
   * @return {boolean}
   */
  function selfConsistent(price, discount, quota) {
    if (!(price > 0)) return false;
    if (discount > price) return false;
    if (quota > 0 && discount > quota) return false;
    return true;
  }

  /**
   * 把一组券金额归一到「元」。
   * @param {Object} amounts - { price, couponDiscount, couponQuota }
   * @param {Object} [opts] - { isHandpick } 来源标记：'1' 手选池（元）/ 其他 采集池
   * @return {{ price: number, couponDiscount: number, couponQuota: number, converted: boolean }}
   */
  function normalizeToYuan(amounts, opts) {
    var a = amounts || {};
    var price = Number(a.price) || 0;
    var discount = Number(a.couponDiscount) || 0;
    var quota = Number(a.couponQuota) || 0;

    if (price <= 0 || (discount <= 0 && quota <= 0)) {
      return { price: price, couponDiscount: discount, couponQuota: quota, converted: false };
    }

    // 手选池（Excel 导入）金额多为元：price=192 / discount=27 在数值判据下与「分」同构，
    // 不能靠比例猜。但京东手选池存在分值（面额 > 现价），此时按硬约束 ÷100 并复验。
    if (opts && String(opts.isHandpick) === '1') {
      if (discount > price * 2) {
        var handYuan = discount / 100;
        var handQuota = quota / 100;
        if (handYuan <= price * 2) {
          return {
            price: price,
            couponDiscount: handYuan,
            couponQuota: (handQuota > 0 && handYuan <= handQuota) ? handQuota : 0,
            converted: true,
          };
        }
      }
      return { price: price, couponDiscount: discount, couponQuota: quota, converted: false };
    }

    // ① 现价量级荒谬 → 判定为「分」，现价与面额门槛一起折算
    if (price >= PRICE_MAX_YUAN) {
      var pBig = price / 100;
      var dBig = discount / 100;
      var qBig = quota / 100;
      if (selfConsistent(pBig, dBig, qBig)) {
        return { price: pBig, couponDiscount: dBig, couponQuota: qBig, converted: true };
      }
    }

    // ② 原值即元：绝对关系成立 → 原样保留（绝大多数数据走这里）
    if (selfConsistent(price, discount, quota)) {
      return { price: price, couponDiscount: discount, couponQuota: quota, converted: false };
    }

    // ③ 确定的单位错误：券面额高于现价（券不可能比商品贵），面额与门槛一起 ÷100。
    //    这里不看「门槛 ≤ 现价」：淘宝客到手价常低于跨店门槛，门槛高不代表单位错。
    //    门槛折算后若低于面额（上游「满 30 减 50」这类自相矛盾），丢弃门槛只报立减。
    if (discount > price * 2) {
      var dYuan = discount / 100;
      var qYuan = quota / 100;
      // 券后价可能低于券面额，selfcheck 以 2×现价为异常阈值；÷100 后落回该区间即判为分。
      if (dYuan <= price * 2) {
        return {
          price: price,
          couponDiscount: dYuan,
          couponQuota: (qYuan > 0 && dYuan <= qYuan) ? qYuan : 0,
          converted: true,
        };
      }
    }

    // ④ 折算后仍不自洽：数据本身矛盾。保持原值；门槛低于面额时丢弃门槛。
    return {
      price: price,
      couponDiscount: discount,
      couponQuota: (quota > 0 && discount > quota) ? 0 : quota,
      converted: false,
    };
  }

  /**
   * 金额展示：去掉无意义的两位小数（25 → 25，31.14 → 31.14）。
   * @param {number} v
   * @return {string}
   */
  function money(v) {
    var n = Number(v) || 0;
    return n % 1 === 0 ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  }

  return {
    PRICE_MAX_YUAN: PRICE_MAX_YUAN,
    selfConsistent: selfConsistent,
    normalizeToYuan: normalizeToYuan,
    money: money,
  };
});
