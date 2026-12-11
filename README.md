# 丝鸢 · DSH Silkline (`dsh-silkline`) `v0.3.3`

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.24932703.svg)](https://doi.org/10.5281/zenodo.24932703)
[![Release](https://img.shields.io/github/v/release/yangdw2024/dsh-silkline?style=flat-square&color=2563eb&label=Release)](https://github.com/yangdw2024/dsh-silkline/releases) [![CI](https://img.shields.io/github/actions/workflow/status/yangdw2024/dsh-silkline/ci.yml?branch=main&style=flat-square&logo=githubactions&logoColor=white&label=CI)](https://github.com/yangdw2024/dsh-silkline/actions/workflows/ci.yml) [![Website](https://img.shields.io/badge/Website-Live_Portal-2563eb?style=flat-square&logo=githubpages&logoColor=white)](https://yangdw2024.github.io/dsh-silkline/) [![License](https://img.shields.io/github/license/yangdw2024/dsh-silkline?style=flat-square)](LICENSE) [![Platform](https://img.shields.io/badge/platform-Windows_%7C_macOS_%7C_Linux-475569?style=flat-square)](https://yangdw2024.github.io/dsh-silkline/)

> **让 Agent 在工作站放飞干活，把牵引丝线握在口袋里。**  
> 面向 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) `0.2.x` 的零客户端安装、跨公网/内网 E2EE v2 安全直连、**桌面/手机双端并发审批与提问竞速**、以及 **Bark / Telegram / 飞书双向卡片 + 企业微信单向 Markdown Webhook** 的原生 Cordis 插件 Bundle（MIT 开源协议）。

## 核心特性

- **旗舰级自适应 Mobile PWA（对标原生客户端手感）**：
  - **三态自适应布局与双主题/多强调色**：`<840px` 移动端支持侧滑手势抽屉与虚拟键盘适配（`visualViewport`），`≥840px` 平板/横屏自动常驻左侧会话与 Todo 栏；支持深/浅双主题与 3 套强调色切换；
  - **流式性能与安全渲染**：接入 `agent.status`、`projection.changed`（实时 Todo 清单）、`turn.ended` 与 `assistant.stream`（支持 `thinking` 思考过程扫光与完成后自动折叠）；内置 XSS 免疫 Markdown + 代码块一键复制 + `diff` 语法着色；`tool/call` 与 `tool/result` 按 `callId` 配对折叠成单行胶囊；智能吸底滚动、排队消息实时转插话/撤回、会话搜索与多条并发审批/提问队列切换；
  - **全链路 Fetch SSE + E2EE v2**：使用 `Authorization: Bearer` + `ReadableStream` SSE 指数退避续传（动态携带最新 `sinceSeq`）与 RTT 延迟探测；`GET`/`POST`/SSE 全程支持 `X-Silkline-Proto: 2`（`AES-256-GCM`），支持“公共设备仅会话期保存”。
- **桌面端「设置 → 丝鸢 Silkline」与侧栏快捷弹层**：
  - 点击左下角丝鸢图标即开快捷控制台（一键切换模式、待处理审批直达批准/拒绝、在线设备统计、直接生成扫码 QR）；
  - 设置页支持**穿透热切换（LAN / Tailscale Serve / Cloudflare Tunnel）**、**连通性自检（含 Tailscale Serve 端口核验）**、**一键导出脱敏诊断快照**、设备在线状态与 L1–L3 权限实时调整、IM 表单防轮询覆盖、降噪开关（`highRiskOnlyForBark`）及**一键测试推送**。
- **离席高频控制能力（RBAC 分级保护）**：
  - **L1 只读工作区变更审阅**：手机端在批准高危操作或 `git push` 前直接查看 `git status` 与统一 Diff；
  - **L2/L3 远程新开会话、模型与权限预设切换**（完整对齐 DSH `0.2.2` `session/modelCatalog`、`session/selectModel`、`permissionPresets.set`）。
- **双端并发竞速审批（`concurrent` 默认模式）与 `userQuestions` / `plan-review` 桥接**：保留 `companion` / `takeover` 模式、400 条 `callId` 日志回扫、`facts` 高危摘要与原子级“附言驳回”。
- **IM 通知与交互联动**：支持 Bark（高危分级强提醒）、Telegram Bot（Webhook / 长轮询 + 内联按钮 + 回复附言驳回）、飞书交互卡片（需配置 Verification Token / Encrypt Key 验签回调）以及企业微信群机器人（仅单向 Markdown 推送，不支持按钮回调）。

## 运行环境与外部依赖声明

- **宿主与运行时**：Node.js >= 20.0.0、DSH Desktop `>=0.2.2-rc.1 <0.4.0-0`。
- **可选外部命令行工具**：
  - `git`：用于 L1 只读工作区状态与统一 Diff 审阅（未安装或非 Git 目录时安全降级）。
  - `cloudflared`（Cloudflare Tunnel）或 `tailscale`（Tailscale Serve）：仅在启用远程公网/内网穿透模式时按需调用；默认仅启用本地或局域网直连（`host: 0.0.0.0`、`port: 3091`）。
- **公网暴露与安全提醒**：启用公网隧道模式会暴露加密通道至公网；请勿在未知来源设备确认配对码，并在不再需要远程控制时及时在桌面端「设备管理」中吊销设备或切回仅本地模式。

## 安装方式

### 方式一：从 npm 一键安装（推荐）

```bash
dsh plugin --profile web add dsh-silkline
```

### 方式二：从 GitHub 安装

```bash
dsh plugin --profile web add github:yangdw2024/dsh-silkline
```

### 方式三：本地零侵入 `--patch` 热调试

```bash
dsh --profile web --patch /绝对路径/dsh-silkline/cordis.dev.yml
```

安装激活后，打开 DSH 页面右上角 **设置 → 丝鸢 Silkline**（或点击左下角丝鸢图标）即可点击「生成配对二维码」或配置 IM 通道。

### 宿主管理接口

配对确认与设备管理通过 DSH 主服务已鉴权路由 `/api/silkline/host/*`（如 `POST /api/silkline/host/pairings/confirm`）在桌面端「设置 → 丝鸢 Silkline」或侧栏弹层完成。

## 安全模型与文档

- [安全模型与已知威胁边界 (`docs/SECURITY_MODEL.md`)](docs/SECURITY_MODEL.md)
- [架构说明 (`docs/ARCHITECTURE.md`)](docs/ARCHITECTURE.md)

## 运行测试与校验

```bash
npm test
npm run verify
```

## License

[MIT](LICENSE)

---

## Governance & Resources

- **Interactive Website**: [https://yangdw2024.github.io/dsh-silkline/](https://yangdw2024.github.io/dsh-silkline/)
- **Trust & Policies**: [Security Policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md)
