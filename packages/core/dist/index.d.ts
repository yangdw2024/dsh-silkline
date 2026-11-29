export type TransportKind = 'lan' | 'tailscale' | 'cloudflare-tunnel'
export type ApprovalMode = 'concurrent' | 'companion' | 'takeover'
export type DeviceLevel = 1 | 2 | 3
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

export interface SilklineConfig {
  host?: string
  port?: number
  transport?: TransportKind
  approvalMode?: ApprovalMode
  approvalTimeoutSec?: number
  defaultDeviceLevel?: DeviceLevel
  pairingTtlSec?: number
  maxEventsPerSession?: number
  stateDir?: string
  tlsCert?: string
  tlsKey?: string
  cloudflareTunnelToken?: string
  cloudflarePublicHostname?: string
  autoConfirmPairing?: boolean
}

export interface PendingApprovalView {
  id: string
  sessionId: string
  toolName: string
  callId: string | null
  reason: string
  fact?: string | null
  factHighlight?: boolean
  command?: string | null
  args: Record<string, unknown> | null
  argsSummary: string
  mode: ApprovalMode
  createdAt: number
  expiresAt: number
  status: 'pending'
}

export interface PendingQuestionView {
  id: string
  sessionId: string
  callId: string | null
  createdAt: number
  questions: Array<{
    id: string
    question: string
    header?: string
    detail?: string
    options?: Array<{ label: string; description?: string }>
    multiSelect?: boolean
    intent?: { kind: string; approve?: string; reject?: string }
  }>
}

export interface SilklineBridgeService {
  getPublicUrl(): string | null
  getPort(): number | null
  getTunnelStatus(): { transport: string; state: string; url: string | null; restarts?: number; lastError?: string | null; tailscaleDetail?: Record<string, unknown> | null } | null
  auth: {
    createPairingTicket(opts?: { deviceName?: string; level?: DeviceLevel }): {
      pairingId: string
      secret: string
      otp: string
      level: DeviceLevel
      expiresAt: number
      qrFragment: string
    }
    confirmPairing(opts: { pairingId?: string; otp?: string; level?: DeviceLevel }): {
      ok: boolean
      deviceId?: string
      deviceName?: string
      level?: DeviceLevel
      error?: string
    }
    rejectPairing(opts: { pairingId?: string; otp?: string }): { ok: boolean; error?: string }
    updateDeviceLevel(deviceId: string, newLevel: DeviceLevel): boolean
    revokeDevice(deviceId: string): boolean
    revokeAllDevices(): number
  }
  adapter: {
    listAllSessions(): Promise<Array<Record<string, unknown>>>
    searchSessions(query: string): Promise<{ items: Array<{ sessionId: string; snippet: string }>; hasMore: boolean }>
    getSessionChanges(sessionId: string): Promise<{ ok: boolean; sessionId: string; workspace: string; isGitRepo: boolean; files: Array<{ status: string; path: string }>; diff: string; truncated: boolean }>
    getSessionState(sessionId: string): Promise<{ cursor: number; active: boolean; running: boolean; queue: Array<Record<string, unknown>> | null; pendingInput: string[] }>
    updateQueue(sessionId: string, opts: { itemId: string; action: { kind: 'edit' | 'remove' | 'steer'; content?: unknown[] } }): Promise<{ ok: boolean }>
    listModels(): Promise<{ defaultModel: Record<string, unknown> | null; models: Array<Record<string, unknown>>; permissionPresets: Array<{ value: string; name: string; description?: string }> }>
    setSessionModel(sessionId: string, opts: { provider?: string; model: string; reasoningEffort?: string }): Promise<{ ok: boolean }>
    setSessionPermission(sessionId: string, permission: string): Promise<{ ok: boolean }>
    createSession(opts?: { workspace?: string; cwd?: string; workspaceId?: string; agentPreset?: string; title?: string }): Promise<{ ok: boolean; session: Record<string, unknown> }>
  }
  coordinator: {
    decide(
      approvalId: string,
      opts: { decision: 'allow' | 'allowed-once' | 'reject' | 'rejected'; note?: string; actor?: string }
    ): Promise<{
      ok: boolean
      approvalId?: string
      sessionId?: string
      outcome?: ApprovalOutcome
      steered?: boolean
      error?: string
    }>
    listPending(): PendingApprovalView[]
    getMode(): ApprovalMode
    setMode(mode: ApprovalMode): ApprovalMode
  }
  questionCoordinator: {
    answer(
      questionId: string,
      opts: { answers: Array<{ id: string; selected: string[]; custom?: string }>; actor?: string }
    ): Promise<{ ok: boolean; questionId?: string; sessionId?: string; error?: string }>
    listPending(): PendingQuestionView[]
  }
  imConfigStore: {
    get(): Record<string, unknown>
    getMasked(): Record<string, unknown>
    update(patch: Record<string, unknown>): Record<string, unknown>
    onChange(fn: (cfg: Record<string, unknown>) => void): () => void
  }
  onNotification(listener: (event: Record<string, unknown>) => void): () => void
  registerImCallback(channel: string, handler: (payload: unknown) => Promise<unknown>): () => void
  dispatchImCallback(channel: string, payload: unknown): Promise<unknown>
  registerImTester(fn: (channel: string) => Promise<{ ok: boolean; channel?: string; error?: string }>): () => void
  testImChannel(channel: string): Promise<{ ok: boolean; channel?: string; error?: string }>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    silklineBridge: SilklineBridgeService
  }
}

export declare const name: 'dsh-silkline'
export declare const inject: {
  readonly required: readonly []
  readonly optional: readonly [
    'sessionProjections',
    'agents',
    'approval',
    'userQuestions',
    'typertGateway',
    'sessionController',
    'permissionPresets',
    'webServer',
    'connection',
  ]
}
export declare const Config: Required<
  Pick<
    SilklineConfig,
    'host' | 'port' | 'transport' | 'approvalMode' | 'approvalTimeoutSec' | 'defaultDeviceLevel' | 'pairingTtlSec'
  >
>
export declare function apply(
  ctx: unknown,
  config?: SilklineConfig
): {
  ready: Promise<{ port: number; host: string; getPublicUrl(): string | null; dispose(): Promise<void> }>
  bridge: SilklineBridgeService
}
