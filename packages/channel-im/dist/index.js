import crypto from 'node:crypto'
import net from 'node:net'

export const name = 'dsh-silkline-im'

export const inject = ['silklineBridge']

export const DEFAULT_CONFIG = {
  notifyOnApproval: true,
  notifyOnQuestion: true,
  notifyOnTurnComplete: true,
  notifyOnTurnError: true,
  highRiskOnlyForBark: false,
  bark: {
    enabled: false,
    serverUrl: 'https://api.day.app',
    deviceKey: '',
  },
  telegram: {
    enabled: false,
    botToken: '',
    chatId: '',
    mode: 'polling',
  },
  feishu: {
    enabled: false,
    webhookUrl: '',
    signingSecret: '',
    verificationToken: '',
    encryptKey: '',
  },
  wecom: {
    enabled: false,
    webhookUrl: '',
  },
}

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true
  const ipVer = net.isIP(h)
  if (ipVer === 4) {
    const parts = h.split('.').map(Number)
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return true
    if (parts[0] === 169 && parts[1] === 254) return true
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true
    if (parts[0] === 192 && parts[1] === 168) return true
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true
    return false
  }
  if (ipVer === 6) {
    if (h === '::1' || h === '::' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
      return true
    }
    if (h.startsWith('::ffff:')) {
      return isPrivateOrLoopbackHost(h.slice(7))
    }
    return false
  }
  return false
}

export function assertSafeWebhookUrl(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl || '').trim())
  } catch {
    throw new Error('invalid_webhook_url')
  }
  if (u.protocol !== 'https:') {
    throw new Error('webhook_must_be_https')
  }
  if (isPrivateOrLoopbackHost(u.hostname)) {
    throw new Error('webhook_ssrf_blocked')
  }
  return u.toString()
}

/**
 * Optional IM Push & Interactive Callback Plugin (`dsh-silkline/im`).
 * Supports Bark, Telegram Bot (Webhook + Long Polling + inline approval/question buttons + reply-to-steer),
 * Feishu / Lark (signed interactive cards + callback card update), and WeCom (企业微信 Webhook).
 */
export function apply(ctx, userConfig = {}) {
  const bridge = ctx.silklineBridge
  const fetchImpl = userConfig.fetchImpl ?? globalThis.fetch
  const telegramMsgMap = new Map() // approvalId | questionId -> { messageId, kind, sessionId }
  const telegramMsgToId = new Map() // message_id -> { kind, id, sessionId }
  const questionMetaMap = new Map() // questionId -> questionPayload

  if (!bridge) {
    throw new Error('[dsh-silkline-im] Missing required service "silklineBridge"')
  }

  let config = resolveEffectiveConfig()
  let pollingActive = false
  let pollingOffset = 0
  let pollingTimer = null

  function resolveEffectiveConfig() {
    const stored = bridge.imConfigStore?.get?.() ?? {}
    return mergeImConfig(mergeImConfig(DEFAULT_CONFIG, stored), userConfig)
  }

  const offImConfig = bridge.imConfigStore?.onChange?.(() => {
    config = resolveEffectiveConfig()
    syncTelegramPolling()
  })

  const offNotify = bridge.onNotification(async (event) => {
    if (event.kind === 'approval.requested' && config.notifyOnApproval) {
      await dispatchApprovalAlert(event.approval, event.publicUrl)
    } else if (event.kind === 'approval.withdrawn') {
      await dispatchApprovalWithdrawal(event)
    } else if (event.kind === 'question.requested' && config.notifyOnQuestion) {
      await dispatchQuestionAlert(event.question, event.publicUrl)
    } else if (event.kind === 'question.withdrawn') {
      await dispatchQuestionWithdrawal(event)
    } else if (event.kind === 'turn.ended') {
      const isErr = event.outcome?.kind === 'error' || event.outcome?.kind === 'aborted'
      if ((isErr && config.notifyOnTurnError) || (!isErr && config.notifyOnTurnComplete)) {
        await dispatchTurnSummary(event)
      }
    }
  })

  async function dispatchApprovalAlert(approval, publicUrl) {
    const deepLink = publicUrl ? `${publicUrl}/#session=${encodeURIComponent(approval.sessionId)}` : ''
    const title = `🪁 DSH 审批请求 · ${approval.toolName}`
    const factLine = approval.fact ? `摘要: ${approval.fact}\n` : ''
    const body = `${factLine}${approval.argsSummary}\n原因: ${approval.reason}`

    const tasks = []
    const allowBark =
      config.bark?.enabled &&
      config.bark.deviceKey &&
      (!config.highRiskOnlyForBark || approval.factHighlight || approval.mode === 'takeover')
    if (allowBark) {
      tasks.push(sendBarkPush({ config: config.bark, title, body, url: deepLink, fetchImpl }))
    }
    if (config.telegram?.enabled && config.telegram.botToken && config.telegram.chatId) {
      tasks.push(
        sendTelegramApprovalCard({
          config: config.telegram,
          approval,
          deepLink,
          fetchImpl,
        }).then((msgId) => {
          if (msgId) {
            telegramMsgMap.set(approval.id, { messageId: msgId, kind: 'approval', sessionId: approval.sessionId })
            telegramMsgToId.set(msgId, { kind: 'approval', id: approval.id, sessionId: approval.sessionId })
          }
        })
      )
    }
    if (config.feishu?.enabled && config.feishu.webhookUrl) {
      const md = [
        `**工具**: \`${approval.toolName}\``,
        approval.fact ? `**操作摘要**: ${approval.fact}` : null,
        `**参数**: \`${approval.argsSummary}\``,
        `**原因**: ${approval.reason}`,
        deepLink ? `\n[打开丝鸢移动端处理](${deepLink})` : null,
      ]
        .filter(Boolean)
        .join('\n')
      tasks.push(
        sendFeishuCard({
          config: config.feishu,
          title,
          markdown: md,
          template: approval.factHighlight ? 'red' : 'orange',
          actions: [
            {
              tag: 'button',
              text: { tag: 'plain_text', content: '✅ 批准一次' },
              type: 'primary',
              value: { kind: 'approval', id: approval.id, decision: 'allowed-once' },
            },
            {
              tag: 'button',
              text: { tag: 'plain_text', content: '❌ 拒绝执行' },
              type: 'danger',
              value: { kind: 'approval', id: approval.id, decision: 'rejected' },
            },
          ],
          fetchImpl,
        })
      )
    }
    if (config.wecom?.enabled && config.wecom.webhookUrl) {
      const md = `### ${title}\n> ${factLine || ''}\n- 工具: \`${approval.toolName}\`\n- 参数: \`${approval.argsSummary}\`\n- 原因: ${approval.reason}${deepLink ? `\n- [打开丝鸢处理](${deepLink})` : ''}`
      tasks.push(sendWecomMarkdown({ config: config.wecom, markdown: md, fetchImpl }))
    }
    await Promise.allSettled(tasks)
  }

  async function dispatchApprovalWithdrawal(ev) {
    const rec = telegramMsgMap.get(ev.approvalId)
    if (rec && config.telegram?.enabled && config.telegram.botToken && config.telegram.chatId) {
      telegramMsgMap.delete(ev.approvalId)
      telegramMsgToId.delete(rec.messageId)
      const badge = ev.outcome === 'allowed-once' ? '✅ 已放行' : `🛑 已结束 (${ev.outcome})`
      const noteLine = ev.note ? `\n附言: ${ev.note}` : ''
      await editTelegramCard({
        config: config.telegram,
        messageId: rec.messageId,
        text: `🪁 DSH 审批单 ${ev.approvalId}\n状态: ${badge}（处理方: ${ev.decidedBy}）${noteLine}`,
        fetchImpl,
      }).catch(() => {})
    }
  }

  async function dispatchQuestionAlert(question, publicUrl) {
    questionMetaMap.set(question.id, question)
    const firstQ = question.questions?.[0]
    if (!firstQ) return
    const isPlan = firstQ.intent?.kind === 'plan-review'
    const deepLink = publicUrl ? `${publicUrl}/#session=${encodeURIComponent(question.sessionId)}` : ''
    const title = isPlan ? `📋 DSH 计划评审请求` : `❓ DSH Agent 提问`
    const body = `${firstQ.header ? `[${firstQ.header}] ` : ''}${firstQ.question}`

    const tasks = []
    if (config.bark?.enabled && config.bark.deviceKey) {
      tasks.push(sendBarkPush({ config: config.bark, title, body, url: deepLink, fetchImpl }))
    }
    if (config.telegram?.enabled && config.telegram.botToken && config.telegram.chatId) {
      tasks.push(
        sendTelegramQuestionCard({
          config: config.telegram,
          question,
          deepLink,
          fetchImpl,
        }).then((msgId) => {
          if (msgId) {
            telegramMsgMap.set(question.id, { messageId: msgId, kind: 'question', sessionId: question.sessionId })
            telegramMsgToId.set(msgId, { kind: 'question', id: question.id, sessionId: question.sessionId })
          }
        })
      )
    }
    if (config.feishu?.enabled && config.feishu.webhookUrl) {
      const options = Array.isArray(firstQ.options) ? firstQ.options : []
      const actions =
        question.questions.length === 1 && !firstQ.multiSelect
          ? options.slice(0, 4).map((opt) => ({
              tag: 'button',
              text: { tag: 'plain_text', content: opt.label },
              type: firstQ.intent?.approve === opt.label ? 'primary' : 'default',
              value: {
                kind: 'question',
                id: question.id,
                qId: firstQ.id,
                label: opt.label,
              },
            }))
          : []
      const md = [
        `**问题**: ${firstQ.question}`,
        firstQ.detail ? `\n\`\`\`markdown\n${String(firstQ.detail).slice(0, 800)}\n\`\`\`` : null,
        deepLink ? `\n[打开丝鸢完整作答](${deepLink})` : null,
      ]
        .filter(Boolean)
        .join('\n')
      tasks.push(
        sendFeishuCard({
          config: config.feishu,
          title,
          markdown: md,
          template: isPlan ? 'blue' : 'wathet',
          actions,
          fetchImpl,
        })
      )
    }
    if (config.wecom?.enabled && config.wecom.webhookUrl) {
      const md = `### ${title}\n${body}${deepLink ? `\n- [打开丝鸢作答](${deepLink})` : ''}`
      tasks.push(sendWecomMarkdown({ config: config.wecom, markdown: md, fetchImpl }))
    }
    await Promise.allSettled(tasks)
  }

  async function dispatchQuestionWithdrawal(ev) {
    questionMetaMap.delete(ev.questionId)
    const rec = telegramMsgMap.get(ev.questionId)
    if (rec && config.telegram?.enabled && config.telegram.botToken && config.telegram.chatId) {
      telegramMsgMap.delete(ev.questionId)
      telegramMsgToId.delete(rec.messageId)
      await editTelegramCard({
        config: config.telegram,
        messageId: rec.messageId,
        text: `🪁 DSH 提问 ${ev.questionId}\n状态: ✅ 已作答（处理方: ${ev.decidedBy}）`,
        fetchImpl,
      }).catch(() => {})
    }
  }

  async function dispatchTurnSummary(ev) {
    const isErr = ev.outcome?.kind === 'error' || ev.outcome?.kind === 'aborted'
    const title = isErr ? `⚠️ DSH 任务中断 (${ev.sessionId})` : `✅ DSH 任务完成 (${ev.sessionId})`
    const body = `状态: ${ev.outcome?.kind ?? 'completed'}`
    const deepLink = ev.publicUrl ? `${ev.publicUrl}/#session=${encodeURIComponent(ev.sessionId)}` : ''

    const tasks = []
    if (config.bark?.enabled && config.bark.deviceKey && (!config.highRiskOnlyForBark || isErr)) {
      tasks.push(sendBarkPush({ config: config.bark, title, body, url: deepLink, fetchImpl }))
    }
    if (config.feishu?.enabled && config.feishu.webhookUrl) {
      tasks.push(
        sendFeishuCard({
          config: config.feishu,
          title,
          markdown: `${body}${deepLink ? `\n[查看会话输出](${deepLink})` : ''}`,
          template: isErr ? 'red' : 'green',
          fetchImpl,
        })
      )
    }
    if (config.wecom?.enabled && config.wecom.webhookUrl) {
      tasks.push(
        sendWecomMarkdown({
          config: config.wecom,
          markdown: `### ${title}\n${body}${deepLink ? `\n- [查看输出](${deepLink})` : ''}`,
          fetchImpl,
        })
      )
    }
    await Promise.allSettled(tasks)
  }

  /**
   * Handles incoming Telegram updates (`callback_query` for approvals/questions,
   * and reply-to-message text for Reject & Steer).
   */
  async function handleTelegramUpdate(update) {
    if (update?.callback_query) {
      const cb = update.callback_query
      if (!cb?.data || typeof cb.data !== 'string') return { handled: false }
      if (
        config.telegram?.chatId &&
        String(cb.message?.chat?.id ?? '') !== String(config.telegram.chatId)
      ) {
        return { handled: false, error: 'chat_id_mismatch' }
      }
      const actor = `telegram:${cb.from?.username || cb.from?.id || 'owner'}`

      const aprMatch = cb.data.match(/^silkline:(allow|reject):([a-zA-Z0-9_]+)$/)
      if (aprMatch) {
        const [, action, approvalId] = aprMatch
        const res = await bridge.coordinator.decide(approvalId, {
          decision: action === 'allow' ? 'allowed-once' : 'rejected',
          actor,
        })
        if (cb.id && config.telegram?.botToken) {
          await answerTelegramCallback({
            config: config.telegram,
            callbackQueryId: cb.id,
            text: res.ok ? (action === 'allow' ? '已批准执行' : '已拒绝') : `处理失败: ${res.error}`,
            fetchImpl,
          }).catch(() => {})
        }
        return { handled: true, result: res }
      }

      const qMatch = cb.data.match(/^silkline:q:([a-zA-Z0-9_]+):(\d+):(\d+)$/)
      if (qMatch && bridge.questionCoordinator) {
        const [, questionId, qIdxStr, optIdxStr] = qMatch
        const qMeta = questionMetaMap.get(questionId)
        const targetQ = qMeta?.questions?.[Number(qIdxStr)]
        const chosenOpt = targetQ?.options?.[Number(optIdxStr)]
        if (!targetQ || !chosenOpt) {
          return { handled: false, error: 'question_option_not_found' }
        }
        const answers = qMeta.questions.map((q) =>
          q.id === targetQ.id ? { id: q.id, selected: [chosenOpt.label] } : { id: q.id, selected: [] }
        )
        const res = await bridge.questionCoordinator.answer(questionId, { answers, actor })
        if (cb.id && config.telegram?.botToken) {
          await answerTelegramCallback({
            config: config.telegram,
            callbackQueryId: cb.id,
            text: res.ok ? `已选择: ${chosenOpt.label}` : `处理失败: ${res.error}`,
            fetchImpl,
          }).catch(() => {})
        }
        return { handled: true, result: res }
      }
      return { handled: false }
    }

    // Reply-to-message steering for Telegram
    const msg = update?.message
    if (msg?.reply_to_message?.message_id && typeof msg.text === 'string' && msg.text.trim()) {
      if (
        config.telegram?.chatId &&
        String(msg.chat?.id ?? '') !== String(config.telegram.chatId)
      ) {
        return { handled: false, error: 'chat_id_mismatch' }
      }
      const linked = telegramMsgToId.get(msg.reply_to_message.message_id)
      const actor = `telegram:${msg.from?.username || msg.from?.id || 'owner'}`
      const text = msg.text.trim()
      if (linked?.kind === 'approval') {
        const res = await bridge.coordinator.decide(linked.id, {
          decision: 'rejected',
          note: text,
          actor,
        })
        return { handled: true, result: res }
      }
      if (linked?.kind === 'question' && bridge.questionCoordinator) {
        const qMeta = questionMetaMap.get(linked.id)
        if (qMeta?.questions?.length) {
          const answers = qMeta.questions.map((q, idx) =>
            idx === 0 ? { id: q.id, selected: [], custom: text } : { id: q.id, selected: [] }
          )
          const res = await bridge.questionCoordinator.answer(linked.id, { answers, actor })
          return { handled: true, result: res }
        }
      }
    }

    return { handled: false }
  }

  /**
   * Handles Feishu interactive card button callbacks.
   */
  async function handleFeishuCallback(body) {
    config = resolveEffectiveConfig()
    if (config.feishu?.enabled !== true) {
      return { handled: false, error: 'feishu_disabled' }
    }
    const value = body?.action?.value
    if (!value || typeof value !== 'object') {
      return { handled: false }
    }
    const actor = `feishu:${body?.user_id || body?.open_id || 'owner'}`

    if (value.kind === 'approval' && value.id) {
      const res = await bridge.coordinator.decide(value.id, {
        decision: value.decision === 'allowed-once' ? 'allowed-once' : 'rejected',
        actor,
      })
      const badge = res.ok
        ? value.decision === 'allowed-once'
          ? '✅ 已批准执行'
          : '🛑 已拒绝执行'
        : `⚠️ ${res.error || '审批已结束'}`
      return {
        handled: true,
        result: res,
        cardResponse: {
          header: {
            title: { tag: 'plain_text', content: `🪁 DSH 审批已处理` },
            template: res.ok && value.decision === 'allowed-once' ? 'green' : 'grey',
          },
          elements: [{ tag: 'markdown', content: `**状态**: ${badge}\n**操作人**: ${actor}` }],
        },
      }
    }

    if (value.kind === 'question' && value.id && value.qId && bridge.questionCoordinator) {
      const qMeta = questionMetaMap.get(value.id)
      const answers = qMeta?.questions
        ? qMeta.questions.map((q) =>
            q.id === value.qId ? { id: q.id, selected: [value.label] } : { id: q.id, selected: [] }
          )
        : [{ id: value.qId, selected: [value.label] }]
      const res = await bridge.questionCoordinator.answer(value.id, { answers, actor })
      return {
        handled: true,
        result: res,
        cardResponse: {
          header: {
            title: { tag: 'plain_text', content: `🪁 DSH 提问已作答` },
            template: res.ok ? 'green' : 'grey',
          },
          elements: [
            {
              tag: 'markdown',
              content: res.ok
                ? `**已选择**: ${value.label}\n**操作人**: ${actor}`
                : `⚠️ ${res.error || '提问已结束'}`,
            },
          ],
        },
      }
    }

    return { handled: false }
  }

  function syncTelegramPolling() {
    const shouldPoll =
      Boolean(config.telegram?.enabled) &&
      Boolean(config.telegram?.botToken) &&
      config.telegram?.mode === 'polling' &&
      !userConfig.fetchImpl &&
      userConfig.disablePolling !== true

    if (shouldPoll && !pollingActive) {
      pollingActive = true
      schedulePollTick(500)
    } else if (!shouldPoll && pollingActive) {
      pollingActive = false
      if (pollingTimer) {
        clearTimeout(pollingTimer)
        pollingTimer = null
      }
    }
  }

  function schedulePollTick(delayMs) {
    if (!pollingActive) return
    pollingTimer = setTimeout(() => {
      void runPollTick()
    }, delayMs)
    pollingTimer.unref?.()
  }

  async function runPollTick() {
    if (!pollingActive) return
    try {
      const endpoint = `https://api.telegram.org/bot${config.telegram.botToken}/getUpdates?timeout=20&offset=${pollingOffset}`
      const resp = await fetchImpl(endpoint)
      const data = await resp.json().catch(() => null)
      if (data?.ok && Array.isArray(data.result)) {
        for (const upd of data.result) {
          if (typeof upd.update_id === 'number' && upd.update_id >= pollingOffset) {
            pollingOffset = upd.update_id + 1
          }
          await handleTelegramUpdate(upd).catch(() => {})
        }
      }
      schedulePollTick(300)
    } catch {
      schedulePollTick(4000)
    }
  }

  async function testChannel(channel) {
    config = resolveEffectiveConfig()
    const title = '🪁 丝鸢 DSH Silkline · 通道测试'
    const body = `测试推送成功 (${new Date().toLocaleTimeString()})`
    try {
      if (channel === 'bark') {
        if (!config.bark?.deviceKey) return { ok: false, error: 'bark_device_key_missing' }
        await sendBarkPush({ config: config.bark, title, body, url: '', fetchImpl })
        return { ok: true, channel }
      }
      if (channel === 'telegram') {
        if (!config.telegram?.botToken || !config.telegram?.chatId) {
          return { ok: false, error: 'telegram_credentials_missing' }
        }
        const endpoint = `https://api.telegram.org/bot${config.telegram.botToken}/sendMessage`
        const resp = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ chat_id: config.telegram.chatId, text: `${title}\n${body}` }),
        })
        const data = await resp.json().catch(() => ({}))
        if (!resp.ok || data?.ok === false) {
          return { ok: false, error: data?.description || `http_${resp.status}` }
        }
        return { ok: true, channel }
      }
      if (channel === 'feishu') {
        if (!config.feishu?.webhookUrl) return { ok: false, error: 'feishu_webhook_missing' }
        await sendFeishuCard({
          config: config.feishu,
          title,
          markdown: body,
          template: 'blue',
          actions: [],
          fetchImpl,
        })
        return { ok: true, channel }
      }
      if (channel === 'wecom') {
        if (!config.wecom?.webhookUrl) return { ok: false, error: 'wecom_webhook_missing' }
        await sendWecomMarkdown({
          config: config.wecom,
          markdown: `### ${title}\n${body}`,
          fetchImpl,
        })
        return { ok: true, channel }
      }
      return { ok: false, error: 'unknown_im_channel' }
    } catch (err) {
      return { ok: false, error: err?.message || 'im_test_failed' }
    }
  }

  const offTgCb = bridge.registerImCallback?.('telegram', handleTelegramUpdate)
  const offFsCb = bridge.registerImCallback?.('feishu', handleFeishuCallback)
  const offImTest = bridge.registerImTester?.(testChannel)
  syncTelegramPolling()

  const imController = { handleTelegramUpdate, handleFeishuCallback, testChannel }
  if (typeof ctx?.provide === 'function') {
    ctx.provide('silklineIm', imController)
  }
  if (!ctx?.silklineIm) {
    ctx.silklineIm = imController
  }

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => {
      pollingActive = false
      if (pollingTimer) clearTimeout(pollingTimer)
      offNotify?.()
      offImConfig?.()
      offTgCb?.()
      offFsCb?.()
      offImTest?.()
      telegramMsgMap.clear()
      telegramMsgToId.clear()
      questionMetaMap.clear()
    })
  }

  return imController
}

async function sendBarkPush({ config, title, body, url, fetchImpl }) {
  const base = assertSafeWebhookUrl(config.serverUrl).replace(/\/$/, '')
  const endpoint = `${base}/push`
  const payload = {
    device_key: config.deviceKey,
    title,
    body,
    group: 'dsh-silkline',
    level: 'timeSensitive',
    ...(url ? { url } : {}),
  }
  await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(payload),
  })
}

async function sendTelegramApprovalCard({ config, approval, deepLink, fetchImpl }) {
  const endpoint = `https://api.telegram.org/bot${config.botToken}/sendMessage`
  const inlineKeyboard = [
    [
      { text: '✅ 批准一次', callback_data: `silkline:allow:${approval.id}` },
      { text: '❌ 拒绝执行', callback_data: `silkline:reject:${approval.id}` },
    ],
  ]
  if (deepLink) {
    inlineKeyboard.push([{ text: '📱 打开丝鸢附言修正', url: deepLink }])
  }
  const factPart = approval.fact ? `摘要: ${approval.fact}\n` : ''
  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      chat_id: config.chatId,
      text: `🪁 DSH 审批请求\n工具: ${approval.toolName}\n${factPart}参数: ${approval.argsSummary}\n原因: ${approval.reason}\n(回复本消息可直接“拒绝并注入纠偏指令”)`,
      reply_markup: { inline_keyboard: inlineKeyboard },
    }),
  })
  const data = await resp.json().catch(() => null)
  return data?.result?.message_id ?? null
}

async function sendTelegramQuestionCard({ config, question, deepLink, fetchImpl }) {
  const endpoint = `https://api.telegram.org/bot${config.botToken}/sendMessage`
  const firstQ = question.questions?.[0]
  const options = Array.isArray(firstQ?.options) ? firstQ.options : []
  const inlineKeyboard = []
  if (question.questions.length === 1 && !firstQ?.multiSelect && options.length > 0) {
    for (let i = 0; i < Math.min(options.length, 4); i++) {
      inlineKeyboard.push([
        {
          text: options[i].label,
          callback_data: `silkline:q:${question.id}:0:${i}`,
        },
      ])
    }
  }
  if (deepLink) {
    inlineKeyboard.push([{ text: '📱 打开丝鸢作答', url: deepLink }])
  }
  const detailSnippet = firstQ?.detail ? `\n\n${String(firstQ.detail).slice(0, 500)}` : ''
  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      chat_id: config.chatId,
      text: `❓ DSH Agent 提问\n${firstQ?.question || ''}${detailSnippet}\n(回复本消息可直接发送自定义文本回答)`,
      reply_markup: { inline_keyboard: inlineKeyboard },
    }),
  })
  const data = await resp.json().catch(() => null)
  return data?.result?.message_id ?? null
}

async function answerTelegramCallback({ config, callbackQueryId, text, fetchImpl }) {
  const endpoint = `https://api.telegram.org/bot${config.botToken}/answerCallbackQuery`
  await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      callback_query_id: callbackQueryId,
      text,
    }),
  })
}

async function editTelegramCard({ config, messageId, text, fetchImpl }) {
  const endpoint = `https://api.telegram.org/bot${config.botToken}/editMessageText`
  await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      chat_id: config.chatId,
      message_id: messageId,
      text,
    }),
  })
}

async function sendFeishuCard({ config, title, markdown, template, actions = [], fetchImpl }) {
  const webhookUrl = assertSafeWebhookUrl(config.webhookUrl)
  const timestamp = String(Math.floor(Date.now() / 1000))
  const elements = [{ tag: 'markdown', content: markdown }]
  if (Array.isArray(actions) && actions.length > 0) {
    elements.push({ tag: 'action', actions })
  }
  const bodyObj = {
    msg_type: 'interactive',
    card: {
      header: {
        title: { tag: 'plain_text', content: title },
        template,
      },
      elements,
    },
  }
  if (config.signingSecret) {
    const stringToSign = `${timestamp}\n${config.signingSecret}`
    bodyObj.timestamp = timestamp
    bodyObj.sign = crypto.createHmac('sha256', stringToSign).update('').digest('base64')
  }
  await fetchImpl(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(bodyObj),
  })
}

async function sendWecomMarkdown({ config, markdown, fetchImpl }) {
  const webhookUrl = assertSafeWebhookUrl(config.webhookUrl)
  await fetchImpl(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      msgtype: 'markdown',
      markdown: { content: markdown },
    }),
  })
}

function mergeImConfig(base, override = {}) {
  return {
    ...base,
    ...override,
    bark: { ...base.bark, ...(override.bark || {}) },
    telegram: { ...base.telegram, ...(override.telegram || {}) },
    feishu: { ...base.feishu, ...(override.feishu || {}) },
    wecom: { ...base.wecom, ...(override.wecom || {}) },
  }
}
