# v2rayN 网络拓扑

> **当前分支：`desktop-widget`（桌面小窗版）**  
> `main` 分支为原网页版；本分支新增 **Electron 无边框悬浮小窗**，可以直接置顶、拖动、调节透明度，不再依赖浏览器标签页展示。原有网页页面仍保留用于兼容与预览。

## 桌面小窗版（desktop-widget）

![Electron 无边框悬浮小窗](docs/preview-desktop.png)

### 特性

- **无边框透明窗口**：`frame: false` + `transparent: true`，圆角面板悬浮在桌面上，默认 `760 × 600`，可自由缩放（最小 `420 × 320`）。
- **窗口置顶**：默认置顶（`alwaysOnTop: true`）；点击标题栏图钉按钮可取消/恢复置顶，状态实时保存。
- **可调透明度**：标题栏滑块支持 **25%–100%**（步进 5%），通过 Electron 原生 `BrowserWindow.setOpacity()` 立即生效并持久化。
- **无网页外框**：小窗只保留紧凑标题栏、图例、拓扑图和底部节点/方案信息；隐藏网页版的导航栏、统计卡片、页脚等大块区域。
- **紧凑拓扑布局**：沿用四层结构「路由方案 → 出口节点 → 命中规则 → 访问域名」，对长规则名/节点名做紧凑截断，节点与间距缩小，适合小尺寸窗口直接查看；仍可拖拽平移、滚轮滚动、点击节点折叠/展开。
- **自带后端**：桌面窗口内直接启动本地采集服务（无需另开 `npm start`）；若 `4173` 已有正在运行的 v2rayN 拓扑服务则自动复用。关闭窗口时若后端由桌面窗口启动，会自动停止并恢复系统代理。
- **窗口行为**：自定义标题栏拖拽移动；最小化、关闭按钮；关闭窗口即退出应用（置顶、透明度、窗口位置和尺寸保存在 Electron 用户配置目录的 `widget-config.json`）。

### 运行桌面小窗

```powershell
cd v2rayn-topology
npm install
npm run desktop
```

`npm run desktop` 会启动 Electron 桌面窗口：

1. 若本机 `127.0.0.1:4173` 已有拓扑服务，直接加载它的 `/widget.html`，不重复启动后端；
2. 否则在本进程内启动采集服务（默认 `4173` / `10809`，自动接管系统代理，关闭窗口自动恢复）；
3. 显示无边框、默认置顶、透明度 100% 的桌面小窗，默认实时模式；点击标题栏的「实时 / 演示」可切换演示数据。

可选参数（传给 `npm run desktop --`）：

| 参数 | 说明 |
| --- | --- |
| `--port <n>` / `--tap-port <n>` | 指定内置后端页面端口 / 采集端口（默认 `4173` / `10809`） |
| `--standalone` | 即使 `4173` 已有服务也强制启动独立内置后端 |
| `--mode demo` | 启动时显示演示数据；默认实时 |
| `--no-proxy-takeover` | 内置后端不自动接管系统代理（适合调试或并行运行多个实例） |
| `--v2rayn-dir <path>` | 指定 v2rayN 安装目录 |

示例：

```powershell
npm run desktop -- --mode demo
npm run desktop -- --standalone --port 4183 --tap-port 10819
```

### 构建 Windows 便携版

```powershell
npm run desktop:dist
```

产物为 `dist/v2rayN-Topology-1.0.0-portable.exe`（Windows x64 便携版，单文件，双击即可运行；构建产物不提交到 Git）。本分支已在本地实际构建并通过便携版启动冒烟测试。

### 桌面版验证

```powershell
# 单元测试（含紧凑标签处理测试）
npm test

# 真正拉起 Electron 无边框窗口：检查预加载桥接、紧凑拓扑、置顶/取消置顶、65% 透明度、恢复状态与退出清理
npm run desktop:smoke
```

`desktop:smoke` 的关键校验：

- 窗口 `alwaysOnTop=true`、`actualOpacity=1`、`frameless=true`、`transparent=true`
- 通过真实 preload IPC 点击取消置顶后 `BrowserWindow.isAlwaysOnTop() === false`
- 调整透明度到 `65%` 后 `win.getOpacity() ≈ 0.65`，滑块标签显示 `65%`
- 恢复置顶/100% 后窗口状态恢复；关闭后独立后端端口释放
- 紧凑拓扑初始 24 个节点（10 个访问域名）正常渲染，见 `docs/desktop-check.json`

---

## 网页版（main 分支功能，本分支同样保留）

一个 **Clash Party 风格的 v2rayN 网络拓扑页面**：用 D3 树把当前流量画成

> 路由方案（绿） → 出口节点（红） → 命中规则（紫） → 访问域名（蓝）

并保留 Clash Party 网络拓扑卡片的布局、配色、统计、拖拽平移与暂停刷新交互；同时按需求移除了来源 IP 和来源端口两层，在命中规则后直接展示访问的网站域名。

![深色主题预览](docs/preview-dark.png)

![浅色主题预览](docs/preview-light.png)

## 特性

- **与 Clash Party `NetworkTopologyCard` 一致的核心体验**
  - 路由方案、出口节点、命中规则默认展开，访问域名直接可见；点击带 `−` 的上级节点即可折叠/展开其子树。
  - 与上游一致的 D3 `tree` 布局、节点宽度测量、圆角矩形、贝塞尔连线、连接数角标、悬停原生提示、流量格式化和暂停按钮。
  - D3 布局参数（节点高 30、水平层间距 40、垂直节点间距 50 等）、HeroUI 默认色板和深浅主题均按 Clash Party 复刻。
- **适配 v2rayN / Xray 的数据语义**
  - 自动发现正在运行的 v2rayN 安装目录，读取当前使用的 `binConfigs/config.json`、`guiConfigs/guiNConfig.json` 与 `guiConfigs/guiNDB.db`。
  - 显示当前选中的节点备注、激活的路由方案名称和规则备注。
  - 直接使用 v2rayN 自带的 `bin/geosite.dat` 与 `bin/geoip.dat` 做规则匹配，无需额外的 Python/Go 依赖。
  - v2rayN 切换节点或路由方案后约 2 秒内自动更新（不重启页面）。
- **实时采集代理（本地、零依赖）**
  - 在 `127.0.0.1:10809` 提供一个 HTTP / HTTPS CONNECT / SOCKS5 采集入口，转发到 v2rayN 当前入站（默认 `127.0.0.1:10808`）。
  - 启动时如果 Windows 系统代理已经开启并指向 v2rayN 入站（例如 `127.0.0.1:10808`），会**自动把系统代理端口替换成采集端口 `10809`**；正常退出（`Ctrl+C`）或点击页面按钮即可恢复原系统代理。这样打开浏览器就能直接看到实时拓扑，不需要手工改代理设置。
  - 采集真实 TCP 与 SOCKS5 UDP 流量，并在拓扑中展示访问的网站域名、连接数与上下行流量；同一规则下同一域名的多条连接自动聚合。
  - 对字面 IP 目标自动嗅探 TLS SNI / HTTP Host，以匹配域名规则；无法得到域名时以目标 IP 作为域名节点的兜底显示。
  - **不修改 v2rayN 的配置、端口和进程**；采集代理与原 v2rayN 入站并行存在。
- **实时 / 演示双模式**
  - 第一次打开且没有采集到流量时自动显示带「演示数据」徽标的演示拓扑，便于先看效果。
  - 只要通过 `10809` 产生真实流量，页面会自动切到实时拓扑；也可以手动点击顶部的「实时 / 演示」切换。
  - 演示数据使用当前 v2rayN 的节点名与路由方案名生成，不会访问网络、不会经过真实代理。
- **浅色 / 深色主题**、实时模式空状态引导、采集地址一键复制、响应式布局。

## 快速开始

环境要求：**Node.js ≥ 22.5**（需要内置的 `node:sqlite` 读取 v2rayN 数据库；Windows 上已在 Node 24.13 验证）。网页版后端和 CLI 启停控制本身没有第三方运行时依赖，可直接运行；桌面小窗需先按上文执行 `npm install` 安装 Electron / electron-builder 开发依赖。

推荐直接使用成对的一键启停（后台运行，不需要一直开着终端窗口）：

| 操作 | 方式 |
| --- | --- |
| 开启（后台运行并打开浏览器） | 双击 [start.cmd](start.cmd)，或执行 `npm run open` |
| 开启（后台运行，不打开浏览器） | `npm run start:background` |
| 停止并恢复系统代理 | 双击 [stop.cmd](stop.cmd)，或执行 `npm run stop`，或点击页面顶栏右上角电源按钮（点击两次确认） |
| 查看运行状态 | `npm run status` |

也可以在前台运行（适合看实时日志，`Ctrl+C` 即停止并恢复系统代理）：

```powershell
cd v2rayn-topology
npm start
```

服务启动后访问：<http://127.0.0.1:4173>（`start.cmd` / `npm run open` 会自动打开）。

默认启动时会：

1. 自动探测正在运行的 v2rayN（也支持常见安装目录）；
2. 读取当前配置、当前节点与当前路由方案；
3. 在 `127.0.0.1:10809` 启动采集代理并转发到 v2rayN 入站端口；
4. 若系统代理正指向 v2rayN 入站，则自动接管系统代理到 `127.0.0.1:10809`，停止时自动恢复；
5. `start.cmd` / `npm run open` 会打开页面。

`start.cmd` / `npm run start:background` / `npm run open` 都通过 `scripts/control.mjs` 管理：后台日志写入 `%TEMP%\v2rayn-topology.log`，运行信息写入 `%TEMP%\v2rayn-topology-runtime.json`；如果已经在运行，再次执行开启命令只会提示地址（带 `--open` 时打开浏览器），不会重复启动或抢占端口。

如果自动探测不到，手动指定 v2rayN 目录：

```powershell
npm start -- --v2rayn-dir "D:\v2rayN-windows-64"
```

> 已在 **v2rayN 7.25.6 + Xray 26.12.22** 的 `binConfigs/config.json` + `guiNDB.db` 布局上实测。
> 页面默认地址是 `http://127.0.0.1:4173`，采集代理默认地址是 `127.0.0.1:10809`，两者都只监听本机回环。

### 端口被占用（EADDRINUSE）怎么办

- 用 `start.cmd` / `npm run start:background` 开启时会先检测已有实例，已经在运行就直接提示地址，不会报端口占用。
- 用前台 `npm start` 时若提示端口被占用：说明已有实例在运行，直接打开 <http://127.0.0.1:4173>，或先执行 `npm run stop` 停掉旧实例再启动。
- 也可以用另一组端口同时运行第二个实例（演示/对照用）：

  ```powershell
  npm start -- --port 4174 --tap-port 10810
  ```

  然后访问 `http://127.0.0.1:4174`，采集代理地址变为 `127.0.0.1:10810`；`start.cmd --port 4174 --tap-port 10810` 同样支持。
- 如果只有 `10809` 被其他程序占用、而 `4173` 正常，页面仍能打开；按页面「采集代理」卡片提示换 `--tap-port` 重启即可。

## 查看真实流量

v2rayN/Xray 仍然监听原来的 `10808`。默认情况下，只要 v2rayN 已开启系统代理（`ProxyEnable=1`、`ProxyServer` 为 `127.0.0.1:10808`），`npm start` 启动后就会自动把系统代理指向采集端口 `127.0.0.1:10809`，**直接用浏览器打开或刷新网页**，流量就会进入拓扑。

- 页面顶栏会显示绿色的「系统代理已接管」按钮；点击它可立即恢复原系统代理（例如回到 `127.0.0.1:10808`），再次点击可重新接管。
- 如果页面当前停在「演示」页签，点一下顶栏的「实时」即可（默认模式在检测到实时流量时会自动切换到实时）。
- 停止服务（终端 `Ctrl+C`、关闭服务窗口）时会自动恢复。即使曾被强制结束，下次启动也会检测备份并恢复原设置，再重新接管。
- 不想自动接管时，可用 `--no-proxy-takeover` 启动；页面仍可通过顶栏按钮手动接管/恢复。
- 如果系统代理未开启，或指向的不是 v2rayN 入站端口，工具不会擅自启用/改写；请先用 v2rayN 打开系统代理，或在浏览器/应用中手动配置 `127.0.0.1:10809`。

### 先用 curl 快速验证

```powershell
# HTTPS（HTTP 代理 CONNECT）
curl.exe -x http://127.0.0.1:10809 https://www.google.com/generate_204

# SOCKS5（含远程域名解析）
curl.exe --socks5-hostname 127.0.0.1:10809 https://www.baidu.com/
```

想观察连接在页面里停留，可以下载一个较慢的文件（另开一个终端执行，同时打开页面）：

```powershell
curl.exe -x http://127.0.0.1:10809 --limit-rate 20k -o NUL "https://speed.cloudflare.com/__down?bytes=3000000"
```

页面顶部会自动从「演示」切到「实时」。在紫色规则节点后即可直接看到蓝色访问域名节点；点击规则节点可折叠或重新展开其下域名。

![通过采集代理观察真实流量](docs/preview-live.png)

### 让浏览器流量进入拓扑

方式一：让本工具自动接管系统代理（默认行为，无需操作）。启动 `npm start` / `start.cmd` 后刷新浏览器页面，顶栏按钮变为「系统代理已接管」即表示生效；退出服务自动恢复。

方式二：手动在系统或浏览器里配置代理（适用于不想自动接管或被 `--no-proxy-takeover` 禁用时）：

- Windows：设置 → 网络和 Internet → 代理 → 手动设置代理 → 使用代理服务器：`127.0.0.1`，端口 `10809`。
- 浏览器插件（如 SwitchyOmega）：HTTP/HTTPS 和 SOCKS5 都填 `127.0.0.1:10809`。

此时浏览器的请求会经过采集代理，再交给 v2rayN/Xray。验证完成后把系统代理改回 `127.0.0.1:10808`，或关闭手动代理即可。

> 自动接管只会把 `ProxyServer` 里的本机 `10808` 端口替换为采集端口，不会改动 v2rayN 的配置，也不会更改 `ProxyOverride`。如果运行期间你手动修改了系统代理，退出时检测到值已变化，就不会用旧值覆盖你的设置。

### 采集代理支持范围

| 入口 | 协议 | 是否计入拓扑 |
| --- | --- | --- |
| `127.0.0.1:10809` | HTTP 代理（`GET http://...`） | 是（TCP） |
| `127.0.0.1:10809` | HTTPS / HTTP `CONNECT host:port` | 是（TCP） |
| `127.0.0.1:10809` | SOCKS5 `CONNECT`（TCP） | 是（TCP） |
| `127.0.0.1:10809` | SOCKS5 `UDP ASSOCIATE` | 是（UDP，按客户端端点 + 目标聚合，空闲 60 秒回收） |

只有**经过 10809** 的流量会出现在实时拓扑中；直接连 `10808`、旁路代理或 TUN 的流量不在统计范围内。

## 页面操作

| 操作 | 效果 |
| --- | --- |
| 点击绿色「路由方案」/ 红色「出口节点」 | 折叠或展开该节点下的整棵子树 |
| 点击紫色「命中规则」 | 折叠或重新展开该规则下的访问域名（默认展开） |
| 查看蓝色「访问域名」 | 命中规则后访问的网站域名；只有 IP 的连接显示目标 IP 作为兜底 |
| 在图表空白处按住左键拖动 | 平移滚动画布 |
| 卡片右上角暂停按钮 | 冻结当前视图（流量统计与节点不再刷新），再次点击恢复 |
| 顶部「实时 / 演示」 | 切换数据源；手动选择后会保存在浏览器本地 |
| 顶部「系统代理已接管 / 接管系统代理」 | 一键接管或恢复 Windows 系统代理；绿色表示当前已接管 |
| 右上角太阳 / 月亮按钮 | 切换浅色 / 深色主题 |
| 顶栏右上角电源按钮 | 第一次点击变为「确认停止」，3.5 秒内再点一次会停止服务并恢复系统代理；出现「服务已停止」提示后即可关闭页面，重新开启用 `start.cmd` / `npm start` |
| 「采集代理」卡片右上角复制按钮 | 复制 `127.0.0.1:10809` |
| 悬停节点 | 浏览器原生提示：节点名、连接数、累计流量（`connections` 保持上游文案） |

说明：默认状态下路由方案、出口节点和命中规则全部展开，直接显示「命中规则 → 访问域名」四层结构；来源 IP 与来源端口已从拓扑、图例和统计中移除。对同一规则下同一域名的多条连接（例如多个 TCP 连接到 `www.google.com`），域名节点会聚合连接数与流量。

## 工作原理

Clash Party 直接从 Mihomo 的 `/connections` API 获取每条连接的 `chains` 与规则。v2rayN 使用的 Xray 并不提供等价的逐连接「规则 + 代理链」查询接口，因此本项目采用**旁路采集 + 本地规则重放**：

```text
应用 / 浏览器 ──HTTP 代理 / SOCKS5──▶ 127.0.0.1:10809 采集代理 ──SOCKS5──▶ 127.0.0.1:10808 v2rayN / Xray
                                             │
                                             │ 访问域名（SNI / Host）、目标、上下行字节
                                             ▼
                 binConfigs/config.json + guiNDB.db + bin/geosite.dat + bin/geoip.dat
                                             │
                                             │ 按当前路由规则重新匹配
                                             ▼
                             SSE /api/stream ──▶ D3 树形拓扑
```

- **路由方案层**：来自 v2rayN 当前激活的 `RoutingItem.Remarks`（例如 `V4-绕过大陆(Whitelist)`）。
- **出口节点层**：
  - 代理出站显示当前选中节点在 `ProfileItem.Remarks` 中的名称；
  - `freedom` 出站显示为「直连」；
  - `blackhole` 出站显示为「拦截」。
  - 若某条分流规则的目标不是 `proxy`/`direct`/`block`，而是**具体配置别名**（v2rayN 7.25.x 会额外生成形如 `<profileId>-proxy-<别名>` 的出站），出口节点会去掉 `<profileId>-proxy-` 前缀，只显示具体配置别名，例如 `🇺🇸 US-vl-cdn-oracle`，不显示内部长标签。
- **命中规则层**：按生成配置里 `routing.rules` 的顺序求值，支持：
  - `domain`：`full:`、`domain:`、`keyword:`、`regexp:`、`geosite:`；
  - `ip`：`geoip:`、单个 IP/CIDR、IPv4/IPv6；
  - `port`、`network`、`protocol`、`inboundTag`、`source`、`sourcePort`；
  - 多条件之间按 AND 语义，多值之间按 OR 语义；规则备注来自 `guiNDB.db` 的 `RoutingItem.RuleSet` 顺序映射。
  - `geosite.dat` / `geoip.dat` 采用轻量 protobuf 读取器按需解析类别；不依赖外部数据服务。
  - 命中「配置别名」出站的规则显示 v2rayN 中的规则备注名，例如 `telegramIP`（网页版与其他规则一致显示为 `telegramIP: geoip:telegram`，桌面紧凑小窗显示规则名 `telegramIP`）。加载器会把 `<profileId>-proxy-<别名>` 正确映射回 `guiNDB.db` 的别名与规则备注，原始别名/备注保留在 API 的 `outbounds[].alias`、`rules[].alias` 与快照 `extra.ruleRemark` 中。
- **访问域名层**：优先取 SOCKS5 请求中的域名、HTTP 代理主机名、TLS SNI 或 HTTP Host；对只有目标 IP 且无法嗅探域名的连接，以目标 IP 作为兜底显示。同一规则下指向同一域名的多条连接聚合为一个域名节点。来源 IP 与端口只保留在内部采集元数据中，不再出现在拓扑、图例或统计中。
- **流量**：采集代理在 TCP 中继与 SOCKS5 UDP 中继上按实际转发的载荷字节累计，连接关闭即从拓扑移除；暂停按钮只冻结 UI 视图。
- 规则/出口为**按当前活动配置的本地重放**，并非从 Xray 进程内部读取的决策快照。节点或路由方案切换后，既有连接也会按最新配置展示。

## 命令行与配置

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--port <n>` | `4173` | 页面与 API 端口 |
| `--host <addr>` | `127.0.0.1` | 页面监听地址 |
| `--tap-port <n>` | `10809` | 采集代理端口；端口被占用时页面仍能打开，但仅演示模式可用 |
| `--upstream-host <addr>` | `127.0.0.1` | v2rayN 入站地址 |
| `--upstream-port <n>` | 自动读取 | v2rayN 入站端口（默认 `10808`） |
| `--v2rayn-dir <path>` | 自动探测 | v2rayN 安装目录，例如 `D:\v2rayN-windows-64` |
| `--open` | 关闭 | 启动后打开默认浏览器（`start.cmd` 会带上） |
| `--no-tap` | 关闭 | 不启动采集代理，只提供页面/演示/配置状态 |
| `--no-proxy-takeover` | 关闭 | 禁用自动接管 Windows 系统代理（采集代理仍启动，页面可手动接管/恢复） |
| `--no-reload` | 关闭 | 禁用每 1.8 秒的 v2rayN 配置热重载检查 |

环境变量：`V2RAYN_HOME` / `V2RAYN_PATH`（指定目录）、`V2RAYN_TOPOLOGY_PORT`、`V2RAYN_TOPOLOGY_TAP_PORT`。

页面 URL 查询参数：

- `?mode=live` / `?mode=demo`：首次打开时的数据模式；
- `?theme=dark` / `?theme=light`：首次打开时的主题。

API 端点（仅本机）：

| 端点 | 用途 |
| --- | --- |
| `GET /api/health` | 服务、v2rayN 检测和采集代理状态 |
| `GET /api/meta` | 清洗后的 v2rayN 元数据（节点名、协议/传输/安全、路由方案、规则备注、采集代理地址、限制说明；不含密码/UUID/私钥） |
| `GET /api/snapshot` | 当前连接的 Clash 风格快照（`metadata` / `chains` / `rule` / `rulePayload` / `upload` / `download`） |
| `GET /api/stream` | SSE 长连接，约每 450ms 推送一次 `snapshot` 事件 |
| `GET /api/system-proxy` | 读取当前 Windows 系统代理与接管状态（仅本机调用） |
| `POST /api/system-proxy/takeover` | 把指向 v2rayN 入站的系统代理端口替换为采集端口（顶栏按钮调用） |
| `POST /api/system-proxy/release` | 恢复接管前的系统代理设置（顶栏按钮调用；正常退出也会自动调用） |
| `POST /api/shutdown` | 优雅停止服务并恢复系统代理（页面电源按钮和 `scripts/control.mjs stop` 调用） |

## 项目结构

```text
v2rayn-topology/
├─ electron/
│  ├─ main.mjs         Electron 主进程：无边框透明置顶窗口、透明度、IPC、配置持久化、内置后端生命周期
│  └─ preload.cjs      contextBridge 安全桥接（置顶/透明度/最小化/关闭/状态事件）
├─ server/
│  ├─ index.mjs        HTTP 静态服务、API、SSE、配置热重载、CLI
│  ├─ proxy.mjs        采集代理：HTTP 代理/CONNECT、SOCKS5 TCP 与 UDP ASSOCIATE、SNI/Host 嗅探
│  ├─ v2rayn.mjs       v2rayN 目录发现、生成配置/SQLite 读取、规则备注映射、节点/路由元数据
│  ├─ router.mjs       Xray 路由规则编译与匹配引擎、规则摘要
│  ├─ geo.mjs          geosite.dat / geoip.dat protobuf 轻量读取与域名/IP 匹配
│  ├─ systemProxy.mjs  Windows 系统代理读取/接管/恢复、备份与异常退出自愈
│  └─ store.mjs        活动连接表与 Clash 风格快照
├─ public/
│  ├─ index.html       页面骨架
│  ├─ widget.html      桌面小窗专用紧凑页面
│  ├─ widget.css       透明圆角面板、自定义可拖拽标题栏、透明度滑块、紧凑样式
│  ├─ widget.js        小窗数据源（SSE）、紧凑拓扑、暂停/模式切换、桌面控件桥接
│  ├─ widget-core.js   紧凑标签截断与连接预处理（纯函数，带单元测试）
│  ├─ styles.css       HeroUI 配色复刻的拓扑卡片与状态卡片、深浅主题、响应式
│  ├─ app.js           数据源、模式、暂停、主题、元数据卡片、系统代理按钮、SSE 接线
│  ├─ topology.js      D3 渲染器（改编自 Clash Party NetworkTopologyCard，支持紧凑模式）与拖拽平移
│  ├─ topology-core.js 树构建、统计、折叠集合、calcTraffic
│  ├─ demo.js          确定性演示流量
│  ├─ vendor/d3.min.js D3 v7.9.0（本地引入）
│  └─ icons/           Iconify 拉取的 Ionicons 图标（CSS mask 着色）
├─ scripts/
│  ├─ control.mjs     后台启停控制：start / stop / status、PID/日志/运行信息、异常残留恢复
│  ├─ launch-desktop.mjs 启动 Electron 桌面小窗（清理 ELECTRON_RUN_AS_NODE 环境）
│  ├─ desktop-smoke.mjs  Electron 桌面小窗冒烟测试（真实窗口置顶/透明度/紧凑拓扑）
│  ├─ selftest.mjs     读取本机 v2rayN + geodata 的规则/选路自检
│  ├─ udp-selftest.mjs 通过采集代理的 UDP 端到端自检（需服务与 v2rayN 运行中）
│  ├─ ui-check.mjs     无头 Chrome CDP 交互测试 + 演示/浅色预览截图
│  └─ live-preview.mjs 真实浏览器经系统代理的实时采集验证 + 实时预览截图
├─ test/               node:test 单元测试
├─ build/icon.ico      应用图标（便携版 exe 使用）
├─ docs/               预览图、ui-check.json、desktop-check.json
├─ start.cmd           一键开启（后台运行 + 打开浏览器）
├─ stop.cmd            一键停止并恢复系统代理
├─ LICENSE             GPL-3.0（因改编自 GPL-3.0 的 Clash Party 前端逻辑）
└─ THIRD_PARTY_NOTICES.md
```

## 验证

```powershell
# 30 个单元测试：树构建/折叠/统计/流量格式、路由引擎、代理解析与 TLS SNI 嗅探、UDP 报文、系统代理改写、桌面紧凑标签、v2rayN 配置别名映射
npm test

# Electron 桌面小窗：置顶、透明度、无边框、紧凑拓扑、退出释放后端
npm run desktop:smoke

# 打包 Windows x64 便携版 exe（输出到 dist/）
npm run desktop:dist

# 真实读取本机 v2rayN 配置与 geosite/geoip，打印并断言典型选路
npm run selftest

# 需要拓扑服务运行中（start.cmd / npm start）且本机 v2rayN 正在运行；通过采集代理向本地 UDP 回显服务收发数据
npm run selftest:udp

# 需要本机 Chrome 或 Edge；自动化检查页面渲染、规则/IP/端口逐级展开、暂停/恢复、折叠/展开、主题切换、控制台错误并生成预览图
npm run ui-check

# 需要拓扑服务正在运行（系统代理已被自动接管）且 v2rayN 正在运行；用真实 Chrome 经系统代理下载，验证实时拓扑并更新实时预览图
npm run live-preview

# 后台启停与状态
npm run start:background
npm run status
npm run stop

# 可选的 UI 停止按钮测试：执行完其他 UI 检查后会点两次电源按钮，验证服务停止、系统代理恢复
$env:TOPOLOGY_UI_TEST_STOP='1'; npm run ui-check
```

本次交付时在 v2rayN 7.25.6 / Xray 26.12.22 当前白名单配置上验证结果：

- `npm test`：30/30 通过。
- 自定义别名分流自检：当前 v2rayN 中 `telegramIP` 规则目标为配置别名 `🇺🇸 US-vl-cdn-oracle`，原始生成出站标签为 `5365177941836548777-proxy-🇺🇸 US-vl-cdn-oracle`；`npm run selftest` 校验出口节点显示 `🇺🇸 US-vl-cdn-oracle`（无 `<profileId>-proxy-` 前缀），命中规则显示 `telegramIP`，选路结果一致。
- 桌面小窗冒烟测试（`npm run desktop:smoke`）：Electron 真实窗口 760×600、无边框透明、默认置顶；preload 桥接可用；紧凑拓扑渲染 24 个节点（10 个访问域名）；取消置顶后 `isAlwaysOnTop=false`，透明度调到 65% 后原生 `getOpacity()=0.65`，恢复后回到置顶与 100%；关闭窗口后内置后端端口释放（见 `docs/desktop-check.json` 与 `docs/preview-desktop.png`）。
- Windows 便携版：`npm run desktop:dist` 成功生成 `dist/v2rayN-Topology-1.0.0-portable.exe`；直接启动便携版 exe 进行同一冒烟测试，无边框/透明/置顶/65% 透明度与 24 节点紧凑拓扑均通过。
- `npm run selftest`：`www.google.com → Google(proxy)`、`www.baidu.com → 绕过中国域名(direct)`、`doubleclick.net → 广告与遥测(block)`、`110.242.68.66 → 绕过中国IP(direct)`、`1.1.1.1 → cloudflareIP(proxy)` 等均符合预期。
- `npm run selftest:udp`：经真实 v2rayN 转发到本地 UDP 回显成功，快照中出现 UDP 连接（`绕过局域网IP / 直连`，上下行字节匹配），关闭控制连接后连接从快照移除。
- 通过 `10809` 实际发起 HTTP CONNECT、明文 HTTP 代理和 SOCKS5 请求，`/api/snapshot` 实时出现连接并正确标注 `cloudflare域名`、`Google`、`绕过中国域名` 与对应出口；页面实时模式正常显示。
- Windows 系统代理自动接管：启动后 `ProxyServer` 从 `127.0.0.1:10808` 自动变为 `127.0.0.1:10809`，Windows PowerShell 5 的 `Invoke-WebRequest` 不改任何代理参数即经采集代理成功访问 Google 204，`/api/health` 的采集计数增加；调用释放接口后 `ProxyServer` 恢复为 `127.0.0.1:10808`。
- 真实 Chrome 系统代理验证：不传 `--proxy-server` / `--no-proxy-server`，新开无头 Chrome 打开页面并从页面 `fetch` 外部地址；无需任何手动代理设置就产生实时连接 `speed.cloudflare.com → cloudflare域名(geosite:cloudflare) → US-vl-cdn-oracle`，页面顶栏显示「系统代理已接管」，实时节点与统计正常刷新（见 `docs/live-check.json`）。
- 后台启停：`npm run start:background` 成功启动独立后台进程并自动接管系统代理；重复执行只提示「已在运行」；`npm run status` 正确显示运行状态；`npm run stop` 优雅停止并恢复 `ProxyServer=127.0.0.1:10808`，`4173`/`10809` 端口释放、运行文件和代理备份清理。
- `npm run ui-check`：初始 24 个节点（1 路由方案 + 3 出口 + 10 规则 + 10 访问域名），`www.google.com` 聚合 2 条连接；图例仅保留「访问域名」而无来源 IP/来源端口；折叠 Google 规则后变为 23 个节点并隐藏 `www.google.com`，再次展开恢复 24 个；暂停期间统计不变、恢复后继续变化；折叠路由方案仅剩 1 个节点、重新展开恢复 24 个；浅色主题正常；无控制台错误。
- UI 停止按钮（`TOPOLOGY_UI_TEST_STOP=1 npm run ui-check`）：第一次点击电源按钮进入「确认停止」；第二次点击后出现「服务已停止」遮罩、`/api/health` 变为不可用、Windows 系统代理恢复为 `127.0.0.1:10808`，无脚本错误（见 `docs/ui-check.json` 的 `stopUiCheck`）。

## 已知边界

- **只统计经过采集代理的连接**。默认自动接管 Windows 系统代理后，走系统代理的浏览器/应用会自动经过 `10809`；但自行固定使用 `127.0.0.1:10808` 的软件、独立配置代理的插件、TUN 流量以及绕过系统代理的程序仍需手动指向 `127.0.0.1:10809`，否则不会出现。
- **系统代理接管仅支持 Windows**（修改当前用户 `Internet Settings` 的 `ProxyEnable`/`ProxyServer` 并调用 WinINet 刷新）。非 Windows 平台或未开启系统代理时不会修改系统设置，请手动把应用代理设为 `127.0.0.1:10809`。服务正常退出/`Ctrl+C` 会自动恢复；若被强制结束，备份写入 `%TEMP%\v2rayn-topology-system-proxy-backup.json`，下次启动会自动恢复后再接管；若运行期间被其他工具修改，不会用旧值覆盖。
- **规则匹配是当前配置的近似重放**：NAT、DNS 解析结果与 Xray 内部状态不会共享；`geosite:xxx@attr` 这类带属性过滤的条目按未命中处理；`protocol: bittorrent` 等未观测协议不匹配；`domainStrategy` 仅在已知目标 IP 的范围内近似。对 v2rayN 正常生成的 `AsIs` 配置，域名和 IP 规则的匹配与 Xray 行为在实测样例中一致。
- **SNI/Host 嗅探只针对明文可识别的 TLS ClientHello / HTTP 请求**；ECH、非 TLS 且非 HTTP 的协议、TLS 分片记录（跨多个 TLS record 的 ClientHello）只会按目标 IP 归类，可能落入兜底规则。
- **UDP 仅支持 SOCKS5 UDP ASSOCIATE**，不转发分片 UDP；UDP 流按「客户端端点 + 目标」聚合，空闲 60 秒后从拓扑移除。普通 HTTP 代理本身不承载 UDP。某些应用在代理拒绝 UDP 时可能报错而不是自动退回 TCP。
- **连接在暂停/继续期间的配置切换**：节点或路由方案在 v2rayN 中切换后，已有连接的展示会随最新配置变化；采集代理的上游端口若在 v2rayN 中被修改，也会自动跟随到新入站端口。
- **v2rayN 版本差异**：优先适配 7.25.x 的 `binConfigs/config.json` 与 `guiNDB.db`。更旧版本若只有根目录 `config.json`，页面仍可使用但可能只能显示配置里的出站标签，无法映射节点/规则备注。Node < 22.5 缺少 `node:sqlite` 时会退化为无 SQLite 模式。
- 这是一个**独立的本地 Web 页面 + 采集适配器**，不是嵌入 v2rayN 主窗口的补丁，也不替代 v2rayN 自身的 UI；不会修改 v2rayN 安装目录。

## 许可证与致谢

本项目的网络拓扑树构建与 D3 渲染逻辑改编自 [Clash Party](https://github.com/mihomo-party-org/clash-party)（GPL-3.0），因此项目整体以 **GNU GPL v3.0** 发布，详见 [LICENSE](LICENSE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

D3.js（ISC）与 Ionicons（MIT）的版权与许可说明同样列在第三方声明中。

v2rayN 与 Xray 是其各自权利人的项目；本仓库不包含它们的二进制文件，也不修改其安装。
