# coupon · 协作记忆

<!-- HOT:START (build-hotmem.js，勿手改块内) -->

# coupon · 热记忆片段（自动生成，勿手改）

> 由 `knowledge/scripts/build-hotmem.js` 从库内 `hot: true` 条目编译，事实源是知识库仓。
> 生成时间：2026-12-18 10:26Z　条数：4
- **Search Console「重复网页」告警按内容层修：构建端加质量闸 + 重复组归并 canonical，中台存量条目行不删**（2026-12-18）
  `buy/*` 的「重复网页，Google 选择的规范网页与用户指定的不同」不是 canonical 写法错，而是**内容层有薄页与同义页**，所以修在构建端而非声明端。三条现行口径：① **条件收录**——命中券卡数 `< MIN_INDEX_CARDS(3)` 的页保持模板默认 `noindex` 并退出 sitemap，但**文件仍写盘**；② **归并而非硬扛**——券集合逐字相同的重复组只留券数多者自指 canonical，其余指向它并退图，把声明对齐到 Google 会自选的那个；③ **不删中台 `couponCommercialEntry` 存量冗余行**——`deploy.yml` 同步用 `tar xmf`（只增不删），条目从 `commercialList` 消失只会让线上残留 `index,follow` 却不在图的孤儿页，比 noindex 更难收。
  出处：`10-projects/coupon/decisions.md:83`
- **Search Console「重复网页，Google 选择的规范网页与用户指定的不同」根因是中台与构建期两套取数口径不一致，不是 canonical 写错**（2026-12-18）
  coupon `buy/<slug>.html` 的自指 canonical 本身全对，告警来自**内容层的真空壳**：2026-12-18 实测 60 页中 **25 页 `cards=0`、10 页 `cards≤2`**（比价表落空态、0 券卡、FAQ 逐页只换 kw），Google 把这簇近似薄页聚成一组、无视声明的 canonical 自选其一。
  出处：`10-projects/coupon/pitfalls.md:106`
- **架构口径：零依赖纯静态 + 部署前可选预渲染**（2026-12-09）
  coupon（小满券仓 · coupon.zangeng.com）为**零依赖纯静态站**，券数据接口 + 部署前可选预渲染（`scripts/build.js`，CI fail-soft——预渲染失败不阻断发布）；数据源架构与空卡根因规避见跨站规范。
  出处：`10-projects/coupon/decisions.md:16`
- **reload 是异步的，立刻 curl 会把已生效的配置误判为失败**（2026-12-08）
  `nginx -s reload` 之后**立刻**探测会命中仍在服务的旧 worker，从而误判「修复失败」并把本已生效的配置回滚掉。复验必须带重试等待——coupon 的实现是最多 10 次 × 3s。另：宝塔侧的生效配置在面板 vhost（`html_<域名>.conf`），仓库里的 `deploy/nginx.conf` 只是版本化副本，不同步它就会出现「部署成功但不生效」。
  出处：`10-projects/coupon/pitfalls.md:31`
> ⚠ 超出 3000B 预算，已丢弃 2 条（按日期从新到旧保留）；未列出的条目见库内源文件。
<!-- HOT:END -->
