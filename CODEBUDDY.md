# coupon · 协作记忆

<!-- HOT:START (build-hotmem.js，勿手改块内) -->

# coupon · 热记忆片段（自动生成，勿手改）

> 由 `knowledge/scripts/build-hotmem.js` 从库内 `hot: true` 条目编译，事实源是知识库仓。
> 生成时间：2026-12-09 09:50Z　条数：4
- **架构口径：零依赖纯静态 + 部署前可选预渲染**（2026-12-09）
  coupon（小满券仓 · coupon.zangeng.com）为**零依赖纯静态站**，券数据接口 + 部署前可选预渲染（`scripts/build.js`，CI fail-soft——预渲染失败不阻断发布）；数据源架构与空卡根因规避见跨站规范。
  出处：`10-projects/coupon/decisions.md:16`
- **线上过期 `/p/*.html` 壳的删除权归 `remote-prune-p.sh`，手工 `rm` 会造成 404 坏链**（2026-12-08）
  `tar` 同步是增量覆盖、**不删**远端多余文件，所以「构建期删了」不等于「线上没了」；线上该删内容由 `remote-prune-p.sh` 按线上 `sitemap.xml` 差集删除，且**必须先确认 `/p/` 有 200 回退兜底**才动手。手工 `rm` 线上 `p/*.html` 会让旧链接从「200 回退壳」直接变 404 坏链。改动该脚本后必须跑 `coupon/scripts/test-remote-prune-p.sh` 守住五条底线（只删不在图里的壳、回退未确认则一个都不删、vhost 补丁正确、301 表合并合法、诊断报告落站点根之外且成功即删）。
  出处：`10-projects/coupon/pitfalls.md:16`
- **reload 是异步的，立刻 curl 会把已生效的配置误判为失败**（2026-12-08）
  `nginx -s reload` 之后**立刻**探测会命中仍在服务的旧 worker，从而误判「修复失败」并把本已生效的配置回滚掉。复验必须带重试等待——coupon 的实现是最多 10 次 × 3s。另：宝塔侧的生效配置在面板 vhost（`html_<域名>.conf`），仓库里的 `deploy/nginx.conf` 只是版本化副本，不同步它就会出现「部署成功但不生效」。
  出处：`10-projects/coupon/pitfalls.md:31`
- **淘宝券池是只读池，手工编辑下一轮就被采集覆盖**（2026-12-08）
  `taobaoCatalogSync` / `getProductData` 每 19 分钟一轮持续 upsert，写链路还把 `clickURL` / `isUrl` / `isShixiao` 列为 `insertOnlyFields`——手工改动下一轮即被覆盖。因此 `saveOrUpdate` 对 `platform=taobao` 一律返回 `fail`，管理端商品页也不提供编辑入口；下架只有「删除」与「批量标失效」两种手段。
  出处：`10-projects/coupon/pitfalls.md:46`
<!-- HOT:END -->
