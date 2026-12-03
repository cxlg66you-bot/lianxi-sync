# 练习站成绩同步服务

供舒尔特练习室、数独练习室、掼蛋学堂共用的同步 API（Cloudflare Worker + D1）。

- 项目名：`lianxi-sync`
- 端点：`https://lianxi-sync.xzx.workers.dev`
- 不强制邮箱或账号。用户在任一站点生成或输入同步码即可绑定。
- 服务端只保存同步码的哈希，不保存明文，也不收集姓名、邮箱。
- 三个站点的数据按 `schulte` / `sudoku` / `guandan` 分开存放。

本地测试合并逻辑：

```bash
node /workspace/lianxi-sync/test/merge.test.mjs
```


浏览器只访问各站同源的 `/api/sync`（Pages Function 转发到本服务），不再直连 workers.dev。
