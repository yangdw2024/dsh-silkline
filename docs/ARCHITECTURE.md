# 🪁 丝鸢 · DSH Silkline（`dsh-silkline`）完整产品与架构实施规划

> **项目定位**：面向 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) `0.2.x` 的“零 App 安装、跨公网/内网安全直连、专攻**离席高危审批与轻量续控**”的原生 Cordis 插件 Bundle（MIT 协议）。  
> **核心理念**：*让 Agent 在工作站与无头服务器上放飞执行，把一根轻盈可靠的安全牵引线握在口袋里。*

## 1. 品牌命名方案与生态查重

在覆盖 2.7 万余个扩展的 [DSH Plugin Market](https://dsh-plugin.org/) 与 GitHub 开源仓库中完成全量重名排查后，多个常见航海/连接类名称已被社区项目占用：

| 候选或邻近名称 | 生态占用状态 | 现有项目用途 |
| :--- | :--- | :--- |
| `dsh-tether` | 已被占用 | [zexadev/dsh-tether](https://github.com/zexadev/dsh-tether)（Rust + Kotlin + Android APK 远程代理端） |
| `dsh-sonar` | 已被占用 | [Howe829/dsh-sonar](https://github.com/Howe829/dsh-sonar)（深海悬浮余额与用量监控插件） |
| `dsh-helm` | 已被占用 | [sp-yduck/dsh-helm](https://artifacthub.io/packages/helm/dsh-helm/dsh)（Kubernetes Helm 部署 Chart） |
| `dsh-anchor` | 已被占用 | [dsh-anchor](https://github.com/deepseek-ai/deepseek-harness/discussions/2369)（基于文件系统的崩溃恢复与意图对账插件） |
| `dsh-harbor` | 已被占用 | [ZSeven-W/dsh-harbor](https://github.com/ZSeven-W/dsh-harbor)（已安装插件能力盘点与漂移审计台账） |
| `dsh-chime` | 已被占用 | [HtO404/dsh-chime](https://github.com/HtO404/dsh-chime)（任务完成桌面提示音插件） |
| **`dsh-silkline`（丝鸢）** | **完全可用（主选）** | 4 字母零拼写负担，“一线牵引、收放自如”精准对应远程审批与插话控向 |
| `dsh-buoy` / `dsh-flare` | 完全可用（备选） | 分别对应“深海通信浮标”与“高危拦截信号弹”，可留作子包或未来生态扩展名 |

最终确立主包名为 **`dsh-silkline`**（中文品牌名：**丝鸢**），子插件导出路径为 **`dsh-silkline/im`**。

## 2. 生态差异化卡位

相较于现有三类代表方案，**丝鸢（`dsh-silkline`）**不做重型运行时搬运，也不做高带宽远程桌面镜像，而是聚焦于**异步人在回路（Human-in-the-Loop）控制平面**：

| 维度 | [ccch1mneyyy/dsh-go](https://github.com/ccch1mneyyy/dsh-go) | [liguobao/ds-harness-remote](https://github.com/liguobao/ds-harness-remote) | [DSH-mobile-remote-mode-plugin](https://github.com/anonRTtty/DSH-mobile-remote-mode-plugin) | **丝鸢 `dsh-silkline`（本项目）** |
| :--- | :--- | :--- | :--- | :--- |
| **交付形态** | Flutter 原生 Android APK（~1GB 内置 Linux） | 插件 + 跨端客户端 + WebRTC/中继 | 早期局域网纯插件原型（Dev0.1） | **纯 Cordis Bundle + 内置 <20KB PWA + IM 卡片** |
| **iOS 可用性** | 无公开安装包，需 Mac 自签名编译 | 依赖受邀托管中继或自建 coturn | 仅限同一局域网明文 HTTP | **Safari 扫码直连 + Bark/Telegram/飞书锁屏秒推** |
| **审批闭环** | 偏本机执行或全量遥控 | 偏同步桌面镜像，弱异步提醒 | 尚未打通 L3 工具审批 | **伴随/离席双模状态机 + `callId` 参数还原 + 附言驳回** |
| **安全与开源边界** | AGPL-3.0（品牌形象不在开源范围内） | 默认依赖中心化中继账号 | 明文 HTTP + `localStorage` 裸存 | **MIT 协议 + SHA-256 哈希存储 + 60s 单次票据/终端 OTP** |

## 3. 对齐 DSH 0.2.x 真实契约的五大架构升级

在初版构想基础上，结合 [DeepSeek Harness 架构规范](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md) 对底层细节做了五项关键校准，彻底消除返工隐患：

1. **攻克 `ApprovalRequest` 省略工具参数的设计约束**：根据 [DSH Approval 子系统文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/approval.md)，`ApprovalRequest` 仅携带 `{ agent, toolName, callId?, reason?, signal? }`，刻意省略工具参数以防二次拷贝漂移。`dsh-silkline` 在防腐层监听 `session/event` 时按 `callId` 实时缓存工具入参（如 Bash 命令或写入路径），推送给手机端和 IM 时自动拼装完整上下文。
2. **双模审批状态机解决多端抢占与悬挂弹窗**：针对社区暴露的全局监听吞掉桌面弹窗（[Discussion #9530](https://github.com/deepseek-ai/deepseek-harness/discussions/9530)）及一端决策后另一端卡片不消失（[Discussion #12923](https://github.com/deepseek-ai/deepseek-harness/discussions/12923)）问题，`ApprovalCoordinator` 设计了两种模式：
   - **伴随提醒模式（`companion`，在工位默认）**：收到 `approval/request` 后先向移动端/IM 发送非阻塞通知，随即立刻调用 `return next()` 交还主机端 WebUI 处理；一旦监听到会话日志落盘 `approval/decided`，立即广播 `approval.withdrawn` 自动撤回手机卡片与修改 Telegram 消息状态。
   - **离席接管模式（`takeover`，离开工位一键切换）**：接管 `approval/request` 瀑布流，将手机/IM 决策与 `approvalTimeoutSec`（超时自动返回 `'rejected'` 故障闭合）及 `req.signal`（中止返回 `'cancelled'`）竞速。
3. **原子级“附言驳回”（Reject & Steer）**：由于 DSH 原生 `ApprovalOutcome` 严格限定为 `'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'` 四个枚举值，不支持直接塞入文本理由，`dsh-silkline` 在用户填写驳回附言时，先以 `'rejected'` 安全拦下高危操作，再立即调用 [@deepseek-ai/dsh-agent](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/agent/README.md) 的 `agent.steer()` 将修正意见注入当前轮次的下一步（`next-step`），实现零停顿纠偏。
4. **三源分离的数据流与游标续传**：明确区分 [dsh-session-projection](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session/session-projection/README.md) 与事件日志的职责边界——用 `session/event` 环形缓冲承接 `Last-Event-ID` / `sinceSeq` 断线增量补齐，用 `agent/assistant-stream` 推送毫秒级流式打字帧，用 `ctx.sessionProjections.snapshot(session)` 读取 `asOfSeq` 对齐的任务清单与权限预设。
5. **标准 `dsh.bundle` 清单与双通道配对**：遵循 [DSH 官方打包发布指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.md)，在根 `package.json` 声明 `dsh.bundle.patch: "./cordis.patch.yml"` 与 `engines.dsh: ">=0.2.0 <0.3.0"`（运行环境需 Node `>=24.9.0`，参考 [ACP 集成实践说明](https://agenticcontrolplane.com/blog/deepseek-harness-acp-integration)），支持 `dsh plugin --profile web add` 一键激活；配对同时支持桌面回环确认与无头服务器 **6 位终端 OTP 确认**，杜绝 SSH/Docker 环境弹窗死锁。

## 4. 四层 Cordis Seam 架构与工程目录

项目严格采用 **Service Definition（接口声明）+ Service Provider（核心与 IM 实现）+ Consumer（移动端与回调消费）** 的接缝设计，所有网络句柄、定时器与子进程统一由 `ctx.effect()` 托管释放：

```text
dsh-silkline/
├── package.json                  # 声明 dsh.bundle.patch 与 engines.dsh 版本契约
├── cordis.patch.yml              # 正式安装生效的插件配置层（dsh-silkline + dsh-silkline/im）
├── cordis.dev.yml                # 本地 --patch 零侵入热调试配置覆盖层
├── packages/
│   ├── core/                     # 主插件（注册 ctx.silklineBridge 服务接缝）
│   │   ├── dist/adapters/        # dsh-v02.js：隔离 DSH 0.2.x API、缓存 callId 参数与事件缓冲
│   │   ├── dist/security/        # auth.js：60s 单次票据、终端 6 位 OTP、SHA-256 存储与 L1-L3 守卫
│   │   ├── dist/approval/        # coordinator.js：Companion/Takeover 双模状态机与附言驳回
│   │   ├── dist/transports/      # server.js：HTTP/HTTPS + SSE 游标续传、Tailscale 与 Cloudflare Tunnel
│   │   └── dist/index.js         # 函数式入口：export const name / inject / Config / apply
│   ├── channel-im/               # 可选子插件（dsh-silkline/im）：Bark / Telegram 按钮回调 / 飞书签名卡片
│   └── mobile-web/               # 零依赖极简移动端 PWA（会话抽屉、工具折叠流、L3 审批浮层、L2 插话栏）
├── scripts/verify-bundle.mjs     # 发布前 Bundle 清单与配置层完整性校验器
└── tests/silkline.test.mjs           # 基于模拟 Cordis 内核的端到端契约与安全回归测试套件
```

## 5. 公网穿透与推送优先级矩阵

为避免 iOS 自签证书信任繁琐、Web Push 必须先加主屏以及 `trycloudflare.com` 随机域名重启导致凭据失效的问题，传输与通知通道按以下优先级落地：

| 场景组合 | 推荐传输通道 | 推荐异步唤醒通道 | 体验特征 |
| :--- | :--- | :--- | :--- |
| **个人主力工作站 / 家庭服务器** | **Tailscale Serve**（固定 `*.ts.net` 可信 HTTPS） | **Bark（iOS）/ Telegram Bot** | 零端口映射、证书全自动可信、PWA Origin 永久固定 |
| **云服务器 / 团队共享开发机** | **Cloudflare Named Tunnel**（自有域名） | **飞书交互卡片 / Telegram Bot** | 无需打开 VPN，点开通知深链直达对应会话审批单 |
| **临时外出应急体验** | **Cloudflare Quick Tunnel** / 局域网直连 | **Telegram 内联按钮直接审批** | 连浏览器都无需打开，直接在聊天窗口点击「批准一次 / 拒绝」 |

## 6. 已完成进度与后续演进路线图

本次推进已直接完成 **v0.1.0 全量核心工程落地与端到端自动化验证**，后续实机联调与社区发布可按以下四步推进：

| 阶段 | 状态 | 核心交付与验收动作 |
| :--- | :--- | :--- |
| **Phase 1：核心骨架与安全闭环** | **已完成** | 完成 `dsh-v02` 防腐层、60 秒单次票据 + 终端 OTP 配对、SHA-256 凭据落盘与 L1–L3 RBAC 权限拦截。 |
| **Phase 2：双模审批与轻量续控** | **已完成** | 完成 `callId` 工具参数拼装、`companion`/`takeover` 双模切换、超时自动拒绝、原子级“附言驳回”及 SSE `sinceSeq` 游标补齐。 |
| **Phase 3：IM 联动与实机 `--patch` 联调** | **代码已就绪，待你本机联调** | 已内置 Bark / Telegram / 飞书卡片与 Mobile PWA；解压工程后执行 `dsh --profile web --patch ./cordis.dev.yml` 即可对真实 Agent 实测。 |
| **Phase 4：生态分发与市场收录** | **下一步（约 1–2 天）** | 录制 15 秒“手机锁屏收到 Bark/TG 提醒 → 点开附言驳回 → Agent 自动改用新方案继续跑”的演示 GIF，执行 `npm publish` 并提交至 [DSH Plugin Market](https://dsh-plugin.org/)。 |
