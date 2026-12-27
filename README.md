# Cloudreve Delighted

基于 [Cloudreve](https://github.com/cloudreve/cloudreve/tree/4ed77c1) 的独立开源分支，使用 Go、Gin、Ent 和 React 实现共享协作、存储管理、账号和审计功能。前端来自 [Cloudreve frontend](https://github.com/cloudreve/frontend/tree/092c1f5)，随本仓库分发。项目沿用 [GPL-3.0](LICENSE)，与上游独立维护。

## 部署

镜像使用原有的工作目录、配置方式、数据卷和端口。首次部署建议先在受信任的网络中完成注册，首个账号是管理员。

```sh
docker run -d --name cloudreve-delighted --restart unless-stopped \
  -p 5212:5212 -p 6888:6888 -p 6888:6888/udp \
  -v cloudreve_data:/cloudreve/data \
  ghcr.io/gryphs/cloudreve-delighted:latest
```

打开 [本地管理界面](http://localhost:5212)。单容器默认使用 SQLite。使用 PostgreSQL 和 Redis 时，在本项目根目录执行 `docker compose up -d`。示例中的数据库只应运行在内部网络。上游的 `CR_CONF_*` 环境变量仍可用。

升级现有实例前，请备份数据库、整个数据目录及外部存储。首次启动会添加新表及用户字段，建议先在副本上演练升级。回滚时一并还原数据库和文件备份。生产环境建议指定经过验证的提交 SHA 镜像标签。

## 使用

- **分享与协作**　在创建分享时设置匿名访客、登录用户、指定用户或用户组的查看、创建、修改和删除权限。文件的「更多操作 → 权限」可进一步限制通过父目录分享访问的内容。上传占用所有者配额。启用付费下载时使用站内积分，管理员可调整余额。同一账号重复打开已购买的分享不会重复扣款。
- **初始快捷方式**　在管理面板的用户与会话设置中选择公开、免费且有效的分享。新用户首次创建个人根目录时生成快捷方式。
- **存储**　在管理面板中为用户组选择多个可用策略，在目录工具栏切换新上传文件的策略。未单独设置的目录继承父目录配置。负载均衡策略按相对权重选择实际存储策略。通过「更多操作 → 转移存储策略」为已有文件或目录创建后台任务。任务转移当前文件版本，旧版本按原有版本策略保留，可能额外占用配额。
- **账号**　在头像菜单或登录页面切换当前浏览器保存的账号。注册邮箱支持域名白名单、黑名单和禁用加号子地址。域名按英文逗号分隔，规则适用于本地邮箱注册。
- **OpenID Connect**　先设置站点外部地址，在身份提供商注册精确回调地址 `https://你的站点/session`。在用户与会话设置中填写 HTTPS Issuer、客户端 ID、密钥和作用域，提供商需支持发现文档、授权码和 PKCE。已有用户在账号安全设置中主动绑定。开启自动创建账号时，要求提供商返回已验证的新邮箱。
- **活动和举报**　可查看文件活动和管理员操作日志。日志包含操作时间、操作者、IP 和浏览器信息，请按站点隐私要求控制访问和留存。用户可对分享或个人主页发起举报，管理员可查看和处理。

## 本地构建

需要 Go 1.26.5、Node.js 24、Yarn 1.22 和 zip。构建时从项目根目录执行以下命令。

```sh
(cd assets && yarn install --frozen-lockfile && NODE_OPTIONS=--max-old-space-size=6144 yarn build)
zip -qr - assets/build > application/statics/assets.zip
go test ./...
CGO_ENABLED=0 go build -trimpath -o cloudreve .
./cloudreve
```

在 Linux 上可使用同一架构的静态可执行文件运行 `docker build -t cloudreve-delighted .`。完整构建步骤见 [GitHub Actions](.github/workflows/container.yml)。

[上游中文说明](docs/upstream/README_zh-CN.md) · [贡献指南](CONTRIBUTING.md) · [许可证](LICENSE)
