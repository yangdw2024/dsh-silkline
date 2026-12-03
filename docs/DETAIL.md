# 丝鸢 · DSH Silkline

面向 DeepSeek Harness (DSH) 0.2.x 的免装 App 远程高危审批、提问竞速与轻量控向插件。

## 核心能力

- **三模式并发审批与提问竞速**：默认 `concurrent` 模式，桌面端弹窗与手机 PWA / IM 卡片同时收到请求，任一端率先作答即自动撤回另一端；支持切换 `companion`（仅伴随提醒）与 `takeover`（离席接管）。
- **工具参数还原与高危事实摘要**：监听 `session/event` 并支持回扫最近 400 条会话日志还原 `callId` 工具参数，高亮提示删除、强推、安装依赖等敏感动作，支持“拒绝并附言纠偏”。
- **免客户端安装 Mobile PWA**：手机浏览器扫码即用，支持自适应双栏布局、安全 Markdown 与红绿 Diff 审阅、工具调用折叠、排队消息实时转插话/撤回、会话搜索、模型/权限切换。
- **端到端加密与零信任 RBAC**：配对时签发一次性 60 秒票据与 32 字节设备密钥，HTTP 与 SSE 流均支持 `AES-256-GCM`（`X-Silkline-Proto: 2`）防重放加密；权限严格按 L1（只读）/ L2（续控）/ L3（审批与权限）分级。
- **IM 通知与交互联动**：支持 Bark（可选仅高危强提醒）、Telegram Bot（长轮询/Webhook、按钮审批与回复附言驳回）、飞书交互卡片（需配置 Verification Token / Encrypt Key 验签回调）与企业微信（单向 Markdown Webhook 推送），并支持控制台一键测试。

## 外部前置依赖与公网暴露风险提示

- **可选外部二进制依赖**：`cloudflared`（Cloudflare Tunnel 穿透）、`tailscale`（Tailscale Serve HTTPS 检测）、`git`（L1 只读工作区 diff 审阅）。
- **公网暴露与安全边界**：
  - 所有宿主管理接口（生成配对二维码、批准/吊销设备、IM 密钥配置）仅挂载在 DSH 主服务鉴权边界下（`/api/silkline/host`），独立移动端端口（默认 `3091`）不暴露管理接口。
  - 启用 Cloudflare Tunnel / Tailscale Serve 将服务暴露至公网时，请使用 `https://` 配合 `X-Silkline-Proto: 2`（AES-256-GCM 端到端加密）；避免在不可信网络下通过明文 HTTP 进行首次配对。
  - 所有远程接口均受 L1–L3 Fail-Closed RBAC 路由表保护，未登记路由默认拒绝（403）；L2 新建会话 `cwd` 限定在授权工作区或用户主目录范围内；IM Webhook URL 强制要求 `https://` 并拦截内网/回环地址（SSRF 防护）。
