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

内置入站请求日志使用路由模板或固定类别，保留请求方法、状态、来源 IP 和耗时。文件路径、检索词和分享口令可能出现在客户端请求地址里，请同时检查反向代理和外部监控的日志配置。升级不会修改历史日志。

## 使用

- **个人工作台**　侧栏的「个人工作台」按账号同步最近使用和星标。可从本人文件或目录的操作菜单批量加星，打开工作台后按名称筛选，点击所在目录定位文件。改名和移动会保留标记，复制不会带走星标。工作台只记录主动进入的本人目录和启动查看器的本人文件，最多保留最近 100 项。移除或清空记录对该账号的所有设备生效，文件和星标仍然保留。分享、回收站和快捷方式不参与记录。
- **分享与协作**　创建分享时可选择查看者、评论者或编辑者，也可分别设置查看、评论、创建、修改和删除权限。评论仅向登录用户开放，升级不会为旧分享自动增加评论权限。指定用户优先于用户组，用户组优先于所有登录用户。文件或子目录的「更多操作 → 权限」可收紧上层分享授予的权限。协作者上传占用所有者配额。文件更新时会检测版本冲突，支持取消、覆盖或另存为。
- **文件讨论**　在文件或目录的「详细信息 → 讨论」中发起话题、回复、解决或重新打开。所有者从个人文件区看到该项的全部反馈，在这里发起的新话题仅自己可见。通过分享链接只能看到同一链接下该项的讨论，回复沿用原话题的范围。撤销分享后，所有者仍可从个人文件区查看原有反馈。删除有回复的话题正文会保留已有回复。
- **待处理**　在「个人工作台 → 待处理」按文件查看未解决话题的数量和最近活动时间。列表汇总本人文件和文件夹上的个人记录与分享反馈。点击名称打开讨论，点击所在目录定位文件。解决全部话题后，该项会从待处理列表移除。
- **收到的分享**　从工作台或「与我共享」进入。明确授权给你或所在组的有效分享会自动列出，已保存的快捷方式仍在原目录。仅凭公开链接可访问的文件不会自动列出。创建分享时，添加收件人后可点「仅限指定用户和组」关闭通用访问。受密码保护的项目解锁前隐藏名称和类型，付费项目仍需按原流程购买。查看收件列表不增加访问或下载次数。
- **初始快捷方式**　在管理面板的用户与会话设置中选择公开、免费且有效的分享。新用户首次创建个人根目录时生成快捷方式。
- **存储策略**　管理员可为用户组指定多个可用策略。用户在目录工具栏设置新上传文件的策略，未单独设置的目录继承父目录配置。负载均衡策略按相对权重选择实际存储策略。
- **存储转移**　通过「更多操作 → 转移存储策略」为已有文件或目录创建后台任务。任务只转移当前版本，保留历史版本和其他文件引用。相同大小的版本替换不增加最终配额占用。转移期间目标存储需有可用物理空间。
- **账号**　在头像菜单或登录页切换当前浏览器保存的账号，在安全设置查看最近登录。注册邮箱支持域名白名单、黑名单和禁用加号子地址。域名逐项精确匹配，支持逗号或换行分隔。过滤规则作用于本地邮箱注册。
- **OpenID Connect**　先设置站点外部地址，在身份提供商注册精确回调地址 `https://你的站点/session`。在用户与会话设置中填写 HTTPS Issuer、客户端 ID、密钥和作用域，使用自动发现或导入发现文档。提供商需支持授权码和 PKCE。已有用户须在账号安全设置中主动绑定。开启自动创建账号时，要求提供商返回已验证的新邮箱。
- **活动和举报**　文件详情提供活动记录。管理员可在「操作日志」和「滥用举报」按时间、类型、状态和用户筛选记录，输入 `#123` 精确查找编号，点击行查看详情或处理举报。两张表都支持排序、翻页和导出当前页 CSV。用户可对分享或个人主页发起举报，默认需要验证码。日志包含操作时间、操作者、IP 和浏览器信息，请按站点隐私要求控制访问和留存。

### 付费分享

登录用户可用站内积分购买分享。管理员可调整余额及分享者分成比例。分成按积分向下取整，默认 100%。同一账号再次访问已购买的链接无需重新扣款。设置口令的分享仍需通过口令验证。

可选的 Stripe Checkout 默认关闭。启用前先为站点配置对外可访问的 HTTPS 地址，随后在用户与会话设置中填写支付密钥、Webhook 签名密钥、币种和每积分对应的最小货币单位数。例如币种选择 CNY，每积分设为 10，则 50 积分的分享收取 500 分，即 5 元。已保存的密钥不会回显。

将 Stripe Webhook 地址设置为 `https://你的站点/api/v4/payment/stripe/webhook`，订阅 `checkout.session.completed` 和 `checkout.session.expired`。仅在服务端确认签名及支付状态、金额、币种后发放访问权。访客的访问凭证保存在当前浏览器的安全 Cookie 中，清理 Cookie 或更换设备后无法使用该凭证。请先使用测试密钥验证自己的支付配置。

## 本地验证

[浏览器测试说明](tests/browser/README.md)介绍了本地 Docker 和无头 Chromium 的配置。可以只运行需要检查的新增功能。例如，在构建 `cloudreve-delighted:test` 镜像并安装浏览器依赖后，执行以下命令。

```sh
cd tests/browser
UI_CASES=child-access,guestwrite,transfer npm run test:flows
npm run test:files
npm run test:oidc
```

`tests/smoke.py` 和 `tests/docker_smoke.py` 使用随机密码和一次性数据目录。后者默认检查单容器 SQLite 和 Compose 的 PostgreSQL、Redis 部署，可通过 `--mariadb`、`--upstream` 和第二个镜像参数指定其他数据库或升级来源。测试仅应在本地 Docker 主机执行。身份服务和支付回调测试使用本地测试数据，无需生产密钥。

本地迭代时可用 `--binary` 只读挂载新编译的静态程序，复用同架构的本地 Delighted 镜像。挂载只影响升级后的程序和新部署，旧版本仍使用原镜像内的程序。检查最终发布镜像时应省略此选项。

```sh
python3 tests/docker_smoke.py cloudreve-delighted:test --binary ./cloudreve
```

## 本地构建

需要 Go 1.26.5、Node.js 24、Yarn 1.22 和 zip。构建时从项目根目录执行以下命令。

```sh
(cd assets && yarn install --frozen-lockfile && NODE_OPTIONS=--max-old-space-size=6144 yarn build)
zip -qr - assets/build > application/statics/assets.zip
go test ./service/activity ./service/share ./service/user ./pkg/filemanager/fs/dbfs
CGO_ENABLED=0 go build -trimpath -o cloudreve .
./cloudreve
```

在 Linux 上可使用同一架构的静态可执行文件运行 `docker build -t cloudreve-delighted:test .`。镜像也可通过[手动发布工作流](.github/workflows/container.yml)构建并发布到 GHCR。工作流不运行测试。

[上游中文说明](docs/upstream/README_zh-CN.md) · [贡献指南](CONTRIBUTING.md) · [许可证](LICENSE)
