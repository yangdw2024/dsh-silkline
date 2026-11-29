export interface SilklineImConfig {
  notifyOnApproval?: boolean
  notifyOnQuestion?: boolean
  notifyOnTurnComplete?: boolean
  notifyOnTurnError?: boolean
  highRiskOnlyForBark?: boolean
  bark?: {
    enabled?: boolean
    serverUrl?: string
    deviceKey?: string
  }
  telegram?: {
    enabled?: boolean
    botToken?: string
    chatId?: string
    mode?: 'polling' | 'webhook'
  }
  feishu?: {
    enabled?: boolean
    webhookUrl?: string
    signingSecret?: string
    verificationToken?: string
  }
  wecom?: {
    enabled?: boolean
    webhookUrl?: string
  }
}

export declare const name: 'dsh-silkline-im'
export declare const inject: {
  readonly required: readonly ['silklineBridge']
  readonly optional: readonly []
}
export declare const Config: Required<SilklineImConfig>
export declare function apply(
  ctx: unknown,
  config?: SilklineImConfig
): {
  handleTelegramUpdate(update: unknown): Promise<{ handled: boolean; result?: unknown; error?: string }>
  handleFeishuCallback(body: unknown): Promise<{ handled: boolean; result?: unknown; cardResponse?: unknown }>
  testChannel(channel: 'bark' | 'telegram' | 'feishu' | 'wecom'): Promise<{ ok: boolean; channel?: string; error?: string }>
}
