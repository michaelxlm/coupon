'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const AMT = require('../assets/js/coupon-amount.js');

/**
 * P1-08：券面额/门槛单位归一（2026-12-07 周度审计）。
 *
 * 上游单位不统一：淘宝客采集池 couponDiscount=promotion_fee（分）而 price/门槛是元，
 * 京东手选池与京东联盟是元。未折算时页面出现「立减¥9501 ¥498」「满3199减3000 ¥199.9」。
 * 口径见 assets/js/coupon-amount.js 头部注释：只用绝对关系判据，禁止按比例/阈值猜。
 */

/** 采集池调用：显式声明不是手选池 */
const collect = (price, couponDiscount, couponQuota) =>
  AMT.normalizeToYuan({ price, couponDiscount, couponQuota }, { isHandpick: '0' });

test('P1-08 主案例：审计报告里的三张卡归一到元', () => {
  // 立减 ¥9501 对 ¥498 → 立减 ¥95.01
  const a = collect(498, 9501, 0);
  assert.equal(a.price, 498);
  assert.equal(a.couponDiscount, 95.01);
  assert.equal(a.couponQuota, 0);
  assert.equal(a.converted, true);

  // 满3199减3000 对 ¥199.9 → 满 ¥31.99 减 ¥30
  const b = collect(199.9, 3000, 3199);
  assert.equal(b.price, 199.9);
  assert.equal(b.couponDiscount, 30);
  assert.equal(b.couponQuota, 31.99);
  assert.equal(b.converted, true);

  // 淘宝客到手价（338）低于跨店门槛（18.38 元）——门槛折算是独立的，不被 price 卡住
  const c = collect(338, 1500, 1838);
  assert.equal(c.couponDiscount, 15);
  assert.equal(c.couponQuota, 18.38);
});

test('P1-08 回归：本来就是「元」的数据不得被过度折算（v1 的坑）', () => {
  // 花生米：¥19 商品立减 ¥12，v1 曾渲染成「券 ¥0.12 ¥0.19」
  const peanut = collect(19, 12, 0);
  assert.equal(peanut.price, 19);
  assert.equal(peanut.couponDiscount, 12);
  assert.equal(peanut.converted, false);

  // ¥191 商品立减 ¥27、满 ¥200 可用：门槛高于现价属正常（到手价 164）
  const phone = collect(191, 27, 200);
  assert.equal(phone.couponDiscount, 27);
  assert.equal(phone.couponQuota, 200);
  assert.equal(phone.converted, false);

  // 比例异常的元数据（93% 折扣）也不动
  const big = collect(49.9, 46, 0);
  assert.equal(big.couponDiscount, 46);
  assert.equal(big.converted, false);
});

test('P1-08：手选池有效元口径保留，分值券按硬约束折算', () => {
  const a = AMT.normalizeToYuan({ price: 192, couponDiscount: 27, couponQuota: 0 }, { isHandpick: '1' });
  assert.equal(a.couponDiscount, 27);
  assert.equal(a.converted, false);

  // 京东手选池实踩：面额 5790 / 现价 198 是分，÷100 后自洽才折算
  const b = AMT.normalizeToYuan({ price: 198, couponDiscount: 5790, couponQuota: 0 }, { isHandpick: '1' });
  assert.equal(b.couponDiscount, 57.9);
  assert.equal(b.couponQuota, 0);
  assert.equal(b.converted, true);

  const c = AMT.normalizeToYuan({ price: 199.9, couponDiscount: 3000, couponQuota: 3199 }, { isHandpick: '1' });
  assert.equal(c.couponDiscount, 30);
  assert.equal(c.couponQuota, 31.99);
  assert.equal(c.converted, true);

  // 折算后仍不自洽的脏数据保持原值，不臆造数字
  const weird = AMT.normalizeToYuan({ price: 1, couponDiscount: 100000, couponQuota: 0 }, { isHandpick: '1' });
  assert.equal(weird.couponDiscount, 100000);
  assert.equal(weird.converted, false);
});

test('P1-08：现价量级荒谬（≥ ¥50000）判为「分」，现价一起折算', () => {
  const r = collect(87999, 5000, 0);
  assert.equal(r.price, 879.99);
  assert.equal(r.couponDiscount, 50);
  assert.equal(r.converted, true);
});

test('P1-08：上游自相矛盾时丢弃低于面额的门槛，不臆造数字', () => {
  // 满 30 减 50（折算后 ¥50 券 / ¥30 门槛）：门槛低于面额本身无意义，只报立减
  const r = collect(60, 5000, 3000);
  assert.equal(r.price, 60);
  assert.equal(r.couponDiscount, 50);
  assert.equal(r.couponQuota, 0);
  assert.equal(r.converted, true);
});

test('P1-08：无法判定单位时保持原值（不猜）', () => {
  // ¥39370 商品立减 ¥14280：两种口径数值上都自洽，单位信息已丢失，保持原值
  const r = collect(39370, 14280, 0);
  assert.equal(r.price, 39370);
  assert.equal(r.couponDiscount, 14280);
  assert.equal(r.converted, false);

  // 面额比现价大且折 100 后仍比现价大 → 数据本身错，原值保留
  const weird = collect(1, 100000, 0);
  assert.equal(weird.couponDiscount, 100000);
  assert.equal(weird.converted, false);
});

test('P1-08：归一必须幂等（前端与中台同时归一不得重复缩小）', () => {
  const cases = [
    [498, 9501, 0], [199.9, 3000, 3199], [338, 1500, 1838], [19, 12, 0],
    [191, 27, 200], [198, 5790, 0], [9.41, 989.1, 0], [87999, 5000, 0], [49.9, 46, 0], [60, 5000, 3000],
  ];
  for (const [price, couponDiscount, couponQuota] of cases) {
    const once = collect(price, couponDiscount, couponQuota);
    const twice = collect(once.price, once.couponDiscount, once.couponQuota);
    assert.deepEqual(twice, { ...once, converted: false }, '二次归一改变了结果：' + JSON.stringify([price, couponDiscount, couponQuota]));
  }
});

test('P1-08：归一后满足审计断言 0 < 面额 ≤ 2×现价、门槛为 0 或 ≥ 面额', () => {
  const cases = [
    [498, 9501, 0], [199.9, 3000, 3199], [338, 1500, 1838], [198, 5790, 0],
    [9.41, 989.1, 0], [19, 12, 0], [191, 27, 200], [229, 25, 200], [49.9, 46, 0], [1728, 600, 2000],
    [87999, 5000, 0], [60, 5000, 3000],
  ];
  for (const [price, couponDiscount, couponQuota] of cases) {
    const r = collect(price, couponDiscount, couponQuota);
    assert.ok(r.couponDiscount > 0 && r.couponDiscount <= r.price * 2, '面额越界：' + JSON.stringify([price, couponDiscount, couponQuota]));
    if (r.couponQuota > 0) {
      assert.ok(r.couponDiscount <= r.couponQuota, '面额高于门槛：' + JSON.stringify([price, couponDiscount, couponQuota]));
    }
  }
});

test('P1-08：空数据与零值直接透传', () => {
  const empty = collect(0, 0, 0);
  assert.deepEqual(empty, { price: 0, couponDiscount: 0, couponQuota: 0, converted: false });
  const noCoupon = collect(99, 0, 0);
  assert.deepEqual(noCoupon, { price: 99, couponDiscount: 0, couponQuota: 0, converted: false });
  // undefined 入参不抛错
  assert.equal(AMT.normalizeToYuan().price, 0);
});

test('P1-08：金额展示去掉无意义的小数', () => {
  assert.equal(AMT.money(25), '25');
  assert.equal(AMT.money(31.14), '31.14');
  assert.equal(AMT.money(95.01), '95.01');
  assert.equal(AMT.money(0.5), '0.5');
});
