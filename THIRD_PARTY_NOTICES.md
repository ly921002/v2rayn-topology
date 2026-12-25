# 第三方组件与参考项目

本项目是一个独立实现，但网络拓扑卡片的结构、树形布局参数、图层配色和折叠/平移交互参考并改编自 Clash Party 的开源实现：

- **Clash Party**（`mihomo-party-org/clash-party`，`smart_core` 分支）
  - 参考文件：`src/renderer/src/components/network/network-topology.tsx`（网络拓扑卡片）、`src/renderer/src/pages/network.tsx`、`src/renderer/src/utils/calc.ts`
  - 许可证：GNU General Public License v3.0（见项目根目录 `LICENSE`）
  - 用途：`public/topology-core.js`、`public/topology.js` 中的树形层级、节点尺寸与间距、贝塞尔连线、折叠逻辑、统计口径和 `calcTraffic` 格式化均按其行为实现；拓扑卡片的 HeroUI 默认配色和 Tailwind 布局也按其默认主题复刻。

其他资产：

- **D3.js v7.9.0**（`https://d3js.org`，ISC License）——以 `public/vendor/d3.min.js` 本地文件形式引入。
- **Ionicons v5**（MIT License）——通过 CSS mask 引入的拓扑网络、服务器、漏斗、访问域名（globe）、桌面、暂停、播放、复制、电源、主题等图标，来自 `public/icons/*.svg`。
- **Electron 43.10.1**（MIT License）——`desktop-widget` 分支的桌面小窗运行时；作为开发依赖安装，Windows 便携版 exe 内嵌 Electron 运行时。
- **electron-builder 26.15.7**（MIT License）——构建 Windows 便携版 exe 的打包工具（仅开发依赖）。

v2rayN、Xray、Clash Party 的商标与著作权归各自权利人所有。本工具不修改 v2rayN 安装目录，也不包含任何订阅或节点凭据。
