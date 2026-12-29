# 本地浏览器回归测试

测试用 Playwright 驱动无头 Chromium 访问实际的 Cloudreve Delighted 容器。请在运行 Docker 的本机执行。测试会创建和修改账号、文件、分享、权限及站点设置，操作范围限于脚本启动的临时容器。

## 运行

1. 按[项目构建说明](../../README.md#本地构建)在 Linux 上生成包含最新前端的本机架构静态可执行文件 `cloudreve`。从仓库根目录构建镜像。已有本地镜像可以跳过这一步。
2. 确认本机有 Docker、Node.js 20 或更高版本、npm 和中文字体。Linux 上如缺少 Chromium 系统依赖，可按 Playwright 的提示安装。
3. 在仓库根目录执行以下命令。

```sh
docker build -t cloudreve-delighted:test .
cd tests/browser
npm ci
npx playwright install chromium
npm test
```

可单独运行两组检查。每次运行都会重新初始化数据。

```sh
npm run test:pages
npm run test:flows
npm run test:live
```

`test:live` 同时打开同一账号的两个独立浏览器环境和另一账号的分享页面。检查 WebSocket 握手、创建、重命名、移动、复制、移入回收站和还原，然后让一个浏览器离线，在断线期间上传并验证重连补读。修改文件内容后比对三端的版本和大小，再由协作者创建目录。最后撤销分享，验证接收人页面清空且两个所有者页面保留文件。整个过程检查页面没有重新加载。

要单独复查部分流程，可以用 `UI_CASES` 指定 `interactions.mjs` 中的场景名。多个名称以逗号分隔。需要上传实际文件后再迁移时，请同时选中 `guestwrite` 和 `transfer`。

```sh
UI_CASES=settings,desktop-oidc,logins npm run test:flows
UI_CASES=guestwrite,transfer,quota npm run test:flows
UI_CASES=lowbalance,payment,guestpayment npm run test:flows
UI_CASES=picker-create,report-recovery,reset npm run test:flows
UI_CASES=protected-share,revoke-access,child-access,default-shortcuts npm run test:flows
UI_CASES=english-compact,expired-account npm run test:flows
UI_CASES=activity,events,audit-table,resolve,report-table npm run test:flows
UI_CASES=translation-upgrade npm run test:flows
UI_CASES=workspace,received,share-limits,discussion,reviews npm run test:flows
UI_CASES=search,search-more npm run test:flows
UI_CASES=storage,recovery,restore npm run test:flows
```

`workspace` 在桌面端添加星标和打开目录，再用英文手机界面从同一账号重试失败的工作台请求。目录被改名且原路径被占用后，旧列表仍应打开正确的文件夹。清空最近记录后星标应继续保留。

`received` 从分享对话框添加指定用户并收紧通用权限。收件人在手机上从原快捷方式目录进入接收列表，验证口令项目隐名、打开流程、访问计数与撤回授权。

`share-limits` 在分享者编辑访问范围期间，由另一个账号用完最后一次下载。确认保存权限后原链接仍然失效，过期时间保持不变。

`discussion` 使用两个独立会话。手机端评论者发起话题并编辑，桌面端所有者同时回复。验证冲突时的草稿保留、评论按纯文本显示、解决后重新打开以及撤权后清除原内容。

`reviews` 在包含超过 100 个文件的目录中创建多个话题。文件被改名且原路径出现新文件后，从待处理列表直达原文件的讨论。随后用手机解决目录本身的话题，检查列表按文件汇总的结果。

`search` 通过键盘打开搜索，在指定目录组合名称、类别和时间，验证跨子目录匹配和范围限制。刷新后逐个移除条件，再在手机打开原地址并用纯筛选检索。

`search-more` 在窄屏上验证输入法确认、切换高级搜索、空页续查和网络错误重试。

`storage` 对照实际生成的当前与历史文件，校验分析用量、移动后定位、切换主版本和清理旧版本。窄屏下也会检查控件布局。

`recovery` 取消一次彻底删除后，重新打开对话框，验证危险选项已清空。将文件移至回收站，再按服务端回执撤销，核对原文件 ID。`restore` 在手机上还原一个原位置被占用的文件。先确认冲突提示，再选择其他目录，验证新旧文件各自的 ID。

其他镜像标签可以通过 `UI_IMAGE` 指定。测试只接受已存在于本地的镜像。复用本机已安装的 Chromium 时，设置 `CHROMIUM_PATH` 为可执行文件的绝对路径。

迭代开发时可用 `UI_BINARY` 将刚构建的 Linux 静态程序只读挂载到临时容器，复用同架构的本地 Delighted 镜像。程序需内嵌本次构建的前端，镜像仍提供入口脚本及媒体工具。最终验证发布镜像时请取消该变量。

```sh
UI_BINARY=../../cloudreve npm run test:pages
```

### 首次加载与 Service Worker

使用生产构建的应用运行 `npm run test:delivery`。脚本先在禁用 Service Worker 的两个新桌面会话和一个新手机会话中访问文件区，记录脚本数量、传输字节和解码字节。再创建单独会话安装 Service Worker，刷新后从分享内连续两次打开文本编辑器，检查缓存只包含同源静态资源。结果保存在 `delivery.json`，缓存字节按读取到的响应正文计算，与首屏传输量分别统计。其他浏览器测试仍然禁用 Service Worker，以便独立验证应用逻辑。

## 检查内容

- 页面巡检覆盖简体中文桌面和手机界面，以及英文平板界面。检查空白页、异常跳转、未翻译文案、脚本异常、HTTP 错误、横向溢出和控件截断。页面包含个人文件、回收站、分享、任务、连接、个人设置、用户资料、登录注册及管理控制台。
- 操作日志和举报表格检查中英文搜索、组合筛选、日期校验、按列排序、翻页期间新增事件、重新打开链接、查看原始记录和 CSV 内容。测试会模拟读取日志和处理举报失败，重试后检查处理人、处理时间和最后一页的页码。
- 语言包升级检查模拟浏览器中的旧版简体中文和英文缓存，验证刷新后导出按钮和退出登录事件显示译文，切换到举报页时复用最新缓存。测试还会核对所有语言的审计条目、事件名称、个人工作台和文件讨论的翻译与动态参数。
- 个人设置检查旧链接是否回到个人资料，再通过桌面选项卡或手机的“更多”菜单进入存储空间，同时验证容量进度条的百分比和读屏文本。另有一组测试会实际上传文件并调整用户组容量，核对使用一半、超额、零配额时设置页与侧栏的进度。
- 单独检查密码不一致的提示、注册表单的键盘提交、支付弹窗打开后余额变化，以及复制过程中在个人目录新建文件夹时原分享列表是否保持不变。举报测试还会模拟一次验证码加载失败，再连接容器检查重新加载和输入错误后的恢复。
- 分享检查包含积分价格上下限、自定义口令、付费链接改价及撤销、操作途中撤回修改权限、用户与组权限优先级、初始化分享快捷方式。还会在同一分享中分别检查被拒绝、只读、可编辑三个子目录的可见性与右键菜单。负载均衡检查将策略池保留一个子策略，再上传文件核对后端实际选择的策略，避免随机权重影响断言。
- 交互检查覆盖账号登录与切换、最近登录、权限搜索与保存、付费分享和积分分成、访客上传、协作者复制与移动、只读限制、目录策略、实际后台转移任务、负载均衡、用户组策略、邮箱过滤、OIDC 配置、举报提交与处理、活动筛选和翻页。还会在 320 像素宽的手机和深色主题下检查弹窗，验证选项文字与勾选框没有重叠。
- 常规巡检只允许访问本次容器映射的本机地址。OIDC 和 Stripe 在常规巡检中检查配置表单，不连接外部身份提供方或支付网关。积分购买直接使用容器内的测试余额。举报测试先验证图形验证码加载与刷新，再由测试管理员切换举报验证码开关，提交后恢复设置。

## 共享文件编辑测试

在本目录运行 `npm run test:files`。此命令单独创建临时容器，不包含在 `npm test` 中。测试上传文本文件，使用协作者账号在浏览器里编辑，随后由文件所有者下载并核对内容。还会检查保存期间继续编辑、取消另存为、版本冲突、撤销写权限后的草稿保护，以及桌面与手机的只读界面。

右键菜单的键盘操作由常规交互测试覆盖。可用 `UI_CASES=child-access npm run test:flows` 单独确认鼠标停在“整理”子菜单时，第一次按 Esc 收起子菜单，第二次按 Esc 关闭主菜单。

## 本地 OIDC 端到端测试

在使用默认 Docker 网桥的 Linux 主机上安装 OpenSSL 命令行工具，再从本目录执行 `npm run test:oidc`。和常规测试一样，可通过 `UI_IMAGE` 指定本地镜像，`CHROMIUM_PATH` 指定本地 Chromium。

脚本在 Docker 网桥地址的临时端口上运行 HTTPS 身份服务，仅将短期测试证书以只读方式挂入本次应用容器。测试浏览器只允许访问本机应用和该身份服务，允许这两者的临时证书。系统证书库不变。测试结束后自动关闭监听端口并移除证书和临时密钥。

测试覆盖浏览器登录跳转、发现文档、PKCE、ID 令牌签名验证、新用户注册、同邮箱冲突、手动绑定、取消解绑和确认解绑、身份提供方取消及服务故障后的重试。完整流程不需要外部账号。

## 结果和隔离

脚本绑定随机的 `127.0.0.1` 端口，创建匿名数据卷，使用随机密码初始化两个临时账号。测试结束后自动移除本次容器和匿名卷。发生强制终止时，可以用 `docker ps -a --filter label=cloudreve-delighted.browser=true` 查找遗留的测试容器。

默认在 `artifacts/` 写入页面截图、交互截图和失败现场截图。`layout.json` 记录页面检查结果，`flows.json` 记录每项交互的视口尺寸、耗时和通过状态。可通过 `UI_ARTIFACTS` 指定独立输出目录。截图可能包含本机生成的分享链接，请保留在本地。自动检查用于定位可量化的布局和行为问题，主题、字体和间距的视觉效果还需结合截图检查。
