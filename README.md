# WikiGuard

为本地 Markdown 知识库提供按用户和文件夹授权的 MCP 服务。管理员通过本机 Web 后台维护用户、组和令牌，AI 客户端通过 Streamable HTTP 搜索、读取和写入授权文件。

当前版本 **v0.2.0**，面向 Apple 芯片 Mac。安装包内置管理后台和 SQLite。

## 飞书群按人查询（源码试用）

[WikiGuard DSH 插件](dsh/README.md) 支持在群内 @ 专用 Bot，以提问人身份只读查询并私聊回复。插件会独占该 Bot，接入前请阅读限制和恢复步骤。连续问答需要从当前源码构建服务。

## 直接让 Agent 安装

复制下面这句话给 WorkBuddy 或 Codex。把路径改成自己的 Wiki 目录，暂时没有目录可以去掉路径。

> 请从 https://github.com/louiseliu/wikiguard 获取 v0.2.0，阅读 AGENTS.md，在当前 Mac 安装并启动 WikiGuard，设置登录自启，给你自己配置 MCP。只读共享「/Users/你的用户名/Documents/我的知识库」。请实际验证连接并报告可见共享数，不要输出令牌。

如果公司已经有一台 WikiGuard 服务器，先从管理员处获得个人 MCP 配置并复制到剪贴板，再把下面的指令交给 Agent（也可先发指令，再按提示复制配置）。

> 请按 https://github.com/louiseliu/wikiguard 的 AGENTS.md 接入已有 WikiGuard。只配置当前客户端，不部署本地服务。等我复制管理员提供的 JSON 后从标准输入导入，验证 MCP，不要显示凭证。

### 手动运行同一套流程

下载并解压 [v0.2.0 源码包](https://github.com/louiseliu/wikiguard/archive/refs/tags/v0.2.0.tar.gz)，在目录中按需执行。脚本下载 [发行版](https://github.com/louiseliu/wikiguard/releases/tag/v0.2.0) 并核对 SHA-256。

| 场景 | 命令 |
|---|---|
| 安装服务并给 Codex 配置只读目录 | `bash install.sh setup codex "/Volumes/Data/Wiki"` |
| 给 WorkBuddy 配置同一目录 | `bash install.sh setup workbuddy "/Volumes/Data/Wiki"` |
| 只启动本机服务 | `bash install.sh server` |
| 在员工 Mac 导入已有配置 | `pbpaste \| bash install.sh connect workbuddy` |
| 验证令牌、工具和可见共享 | `bash install.sh check codex` |
| 打开本机管理后台 | `bash install.sh admin` |
| 停止并取消登录自启 / 恢复自启 | `bash install.sh stop` / `bash install.sh start` |

两个客户端名可以互换。首次 setup 创建专用用户和令牌。没有指定目录时不增加授权，稍后可在管理后台为 WikiGuard-codex 或 WikiGuard-workbuddy 授权。已有同名配置时只做连接检查。客户端重开后可说“用 WikiGuard 的 list_spaces 列出我能访问的目录”。如检查通过但工具未出现，请参阅 [Agent 手册](AGENTS.md)。

**本地文件与权限**　服务通过当前用户的 LaunchAgent 登录启动，注销后停止。程序位于 `~/Library/Application Support/WikiGuard/bin/`，管理凭据保存在同级数据目录的 `admin.key`。仅允许可信的 Mac 用户运行管理服务。客户端使用个人 Bearer 凭证，保存在当前用户可读写的配置文件中。合并前保留带时间戳的备份，备份也可能含敏感信息。勿把配置文件、备份或数据目录加入共享。停服不删除配置和数据。移除接入时请先在后台撤销令牌，再从客户端删除对应条目。

- [Codex](https://developers.openai.com/codex/mcp/) 使用 `$CODEX_HOME/config.toml`，默认 `~/.codex/config.toml`。
- [WorkBuddy](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/MCP-Guide) 使用用户级 `~/.workbuddy/mcp.json`。版本或组织策略可能改变生效位置。
- 仅本机模式自动部署。企业局域网 HTTPS 仍需管理员配置，下文的前台模式与登录自启模式二选一。员工使用已有 HTTPS 服务时只运行 connect。

## 手动前台运行与管理后台

1. 在 Apple 芯片 Mac 上双击编译得到的 wikiguard。终端显示本次管理链接，默认浏览器自动打开后台。保留终端，按 Control+C 停止。关闭浏览器后可从终端重新打开完整链接。重启会重置管理密钥。请勿分享链接或终端截图。本地构建未做 Apple 公证。
2. 在“共享目录”点“添加目录”。在访达选中专用 Wiki 文件夹，按 Option+Command+C，粘贴绝对路径。建议先用非敏感的独立测试目录。根目录默认没有任何授权，已存在的子目录默认继承。新建子目录会直接写入磁盘。取消共享清除该树的权限配置，保留磁盘文件。
3. 在“用户管理”添加员工。需要按组管理时新建用户组并编辑成员。全体员工组自动包含全部员工。
4. 在目录中添加用户或组，选择权限，查看“生效预览”，再点“保存修改”。子目录可以关闭继承，初始复制上级规则，然后自行修改。重新开启继承并保存会丢弃独立规则。
5. 在“访问令牌”给员工生成独立令牌，立即复制配置。原文仅显示一次，数据库保存 SHA-256 摘要。配置包含凭证，请保密。丢失时撤销重发。停用账号会暂时阻断该账号的令牌，重新启用后仍有效，离职时请一并撤销令牌。
6. 在支持 Streamable HTTP 和 Authorization 请求头的 MCP 客户端使用该地址和 Bearer 令牌。生成的 JSON 是示例，客户端配置格式可能不同。先调用 list_spaces，再用返回的共享名作为 list_directory 的 path。可请 AI “列出可用共享目录，再读取 销售部/介绍.md”。不要将管理链接交给 AI。

## 权限与范围

个人规则优先。没有个人规则时，任一匹配组明确禁止则拒绝，否则取匹配组的最高授权。没有匹配即拒绝。要隔离敏感子目录，关闭继承并删除多余的授权。仅获子目录授权时，通往该目录的上级目录名可见。停用、撤销及规则保存对后续调用生效，无法收回已返回的资料。

- 只读允许列目录、搜索文件名和正文、读取及查询大小。贡献增加新建。读写额外允许明确传 overwrite=true 替换已有内容。未提供删除工具。
- list_spaces 无参数。list_directory、read_file、get_file_info 使用 path。search 使用 path、keyword。write_file 使用 path、content 和可选 overwrite。路径以共享目录名开头，使用正斜杠，例如 Sales/产品.md。
- 仅处理 UTF-8 纯文本 md、markdown、txt、csv，读取与写入上限为 1 MiB。隐藏条目、链接和其他格式不提供读取。目录扫描上限 5000，单次列表或检索约 500 项，搜索超时时请缩小路径。管理页面通过右上角按钮刷新，显示最近 300 条操作。日志存入 SQLite，需自行管理留存。
- 请使用专用、已备份、由可信管理员维护的本地目录。写入使用替换方式，可能改变原文件的文件模式、扩展属性和所有者。不要共享密钥、服务运行目录或可执行脚本目录。只授权可信人员写入，尤其注意 AGENTS.md 等可能影响 AI 行为的文件。
- 权限绑定目录路径，外部改名、移动、重新挂载或替换目录前请取消共享，完成后重新配置。不要把不同保密等级的资料编译到同一公开文件中。服务不管理其他本地工具、文件共享或模型的缓存和外发。使用同一台 Mac 的 AI 客户端如果还持有文件系统权限，仍可绕开 MCP。
- 本版针对小型本地试用，操作串行处理。未做独立安全审计、并发压测或跨平台验收。暂不支持企业 SSO、自动启动和文档内容脱敏。

## 服务与数据

管理端固定为 127.0.0.1:8380，密钥随启动随机生成。MCP 默认 http://127.0.0.1:8381/mcp，仅本机使用。服务拒绝带 Origin 的请求，适用于原生客户端或服务端连接。私有配置与日志默认位于 ~/Library/Application Support/WikiGuard/guard.db。停服后备份整个数据目录，Wiki 文件单独备份。-data 参数可指定独立的绝对路径。不要启动多个实例使用同一数据库。

局域网部署需自行准备与内部主机名匹配、客户端信任的证书和私钥，限制网络访问范围。停止默认进程后，在程序所在目录运行（替换地址和证书路径）：

    ./wikiguard -listen wiki.company.local:8381 -cert /absolute/server.crt -key /absolute/server.key

客户端改用 https://wiki.company.local:8381/mcp。管理端保持本机访问。首次部署先在测试目录验证允许与拒绝两种身份。局域网 TLS 未在本次本机验收中测试。

## 源码构建

Apple 芯片 Mac、Go 1.26、Xcode Command Line Tools。已包含嵌入的 index.html，仅修改前端时需要 Node.js 执行 npm ci 和 node build.cjs。

    go test ./...
    go vet ./...
    CGO_ENABLED=1 go build -o wikiguard .
    ./wikiguard

浏览器联调测试需先关闭运行中的实例并确保 8380、8381 端口空闲，安装 Chrome 和 npm ci 后运行 node smoke.cjs。测试仅使用临时目录。

## 许可证

WikiGuard 采用 [MIT 许可证](LICENSE)。第三方版权声明见 [NOTICE.txt](NOTICE.txt)。
