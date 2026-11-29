import crypto from 'node:crypto'

/**
 * Tri-Mode Approval Coordinator for DSH 0.2.x
 *
 * Modes:
 * - 'concurrent' (Default): Non-blocking dual-surface race! Forwards via `next()` so Desktop
 *   WebUI renders normally AND pushes to Mobile PWA + IM simultaneously. Whichever surface
 *   answers first settles the request and dismisses the other (`cancelForwardedRequests` / SSE withdrawal).
 *   If Desktop returns `'unavailable'` or throws `NO_PROVIDER`, keeps waiting for Mobile/IM.
 * - 'companion': Notify Mobile PWA + IM only, immediately hand control to Desktop WebUI.
 * - 'takeover': Remote-exclusive waterfall control with `approvalTimeoutSec` auto-reject.
 */
export function createApprovalCoordinator({
  adapter,
  approvalTimeoutSec = 180,
  initialMode = 'concurrent',
  onEvent,
}) {
  let mode = normalizeMode(initialMode)
  const pending = new Map() // approvalId -> PendingRecord

  function normalizeMode(val) {
    if (val === 'companion' || val === 'takeover' || val === 'concurrent') return val
    return 'concurrent'
  }

  function emit(event) {
    try {
      onEvent?.(event)
    } catch {
      // Isolate listener errors
    }
  }

  const offAdapter = adapter.subscribe((envelope) => {
    if (envelope.kind === 'approval.decided_audit') {
      for (const [id, rec] of pending) {
        if (
          (envelope.callId && rec.callId === envelope.callId) ||
          (envelope.requestId && rec.auditRequestId === envelope.requestId) ||
          rec.sessionId === envelope.sessionId
        ) {
          settleRecord(id, envelope.outcome ?? 'decided_elsewhere', 'host-audit', null)
        }
      }
    }
  })

  const offWaterfall = adapter.registerApprovalAnswerer(async (req, next, scopedAgent) => {
    const agent = req?.agent ?? scopedAgent
    const session = agent?.session ?? null
    const sessionId = session?.id ?? agent?.id ?? 'default'
    const callId = req?.callId ?? null
    const toolContext = adapter.resolveToolCallArgs(sessionId, callId, session)
    const approvalId = `apr_${crypto.randomBytes(8).toString('hex')}`
    const now = Date.now()
    const timeoutMs = Math.max(5, Number(approvalTimeoutSec) || 180) * 1000

    const displayReason =
      typeof req?.displayReason === 'object' && req.displayReason !== null
        ? req.displayReason.zh || Object.values(req.displayReason).find((v) => typeof v === 'string' && v)
        : req?.displayReason

    const publicView = {
      id: approvalId,
      sessionId,
      toolName: req?.toolName ?? toolContext?.toolName ?? 'unknown_tool',
      callId,
      reason: displayReason ?? req?.reason ?? 'Sensitive tool execution requires approval',
      fact: toolContext?.fact ?? null,
      factHighlight: Boolean(toolContext?.factHighlight),
      command: toolContext?.command ?? null,
      args: toolContext?.args ?? null,
      argsSummary:
        toolContext?.summary ??
        (callId ? `(callId: ${callId} — arguments not in cache)` : '(no tool arguments provided)'),
      mode,
      createdAt: now,
      expiresAt: now + timeoutMs,
      status: 'pending',
    }

    if (req?.signal?.aborted) {
      return 'cancelled'
    }

    if (mode === 'companion') {
      const companionRecord = {
        ...publicView,
        requestRef: req,
        resolveWaterfall: null,
        timer: setTimeout(() => {
          settleRecord(approvalId, 'expired', 'timeout', null)
        }, timeoutMs),
      }
      companionRecord.timer.unref?.()
      pending.set(approvalId, companionRecord)

      const onAbort = () => settleRecord(approvalId, 'cancelled', 'signal', null)
      req?.signal?.addEventListener?.('abort', onAbort, { once: true })

      emit({ type: 'approval.requested', approval: publicView })
      return next()
    }

    if (mode === 'concurrent') {
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          settleRecord(approvalId, 'rejected', 'timeout', null)
        }, timeoutMs)
        timer.unref?.()

        const onAbort = () => settleRecord(approvalId, 'cancelled', 'signal', null)
        req?.signal?.addEventListener?.('abort', onAbort, { once: true })

        pending.set(approvalId, {
          ...publicView,
          requestRef: req,
          resolveWaterfall: resolve,
          timer,
          signal: req?.signal,
          onAbort,
        })

        emit({ type: 'approval.requested', approval: publicView })

        // Forward to downstream (Desktop WebUI) concurrently without blocking mobile/IM
        Promise.resolve()
          .then(() => next())
          .then(
            (outcome) => {
              if (!pending.has(approvalId)) return
              if (outcome === 'unavailable' || outcome === undefined) return
              settleRecord(approvalId, outcome, 'desktop-host', null)
            },
            (err) => {
              if (!pending.has(approvalId)) return
              if (err?.code === 'NO_PROVIDER') return
              settleRecord(approvalId, 'unavailable', 'downstream-error', null)
            }
          )
      })
    }

    // 'takeover' mode: remote-exclusive waterfall control
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        settleRecord(approvalId, 'rejected', 'timeout', null)
      }, timeoutMs)
      timer.unref?.()

      const onAbort = () => {
        settleRecord(approvalId, 'cancelled', 'signal', null)
      }
      req?.signal?.addEventListener?.('abort', onAbort, { once: true })

      pending.set(approvalId, {
        ...publicView,
        requestRef: req,
        resolveWaterfall: resolve,
        timer,
        signal: req?.signal,
        onAbort,
      })

      emit({ type: 'approval.requested', approval: publicView })
    })
  })

  async function decide(approvalId, { decision, note, actor = 'mobile' } = {}) {
    const rec = pending.get(approvalId)
    if (!rec) {
      return { ok: false, status: 404, error: 'approval_not_found_or_already_settled' }
    }
    if (rec.mode === 'companion' && !rec.resolveWaterfall) {
      return {
        ok: false,
        status: 409,
        error: 'companion_mode_cannot_override_host_waterfall_switch_to_concurrent_or_takeover',
      }
    }

    const outcome = decision === 'allow' || decision === 'allowed-once' ? 'allowed-once' : 'rejected'
    const trimmedNote = typeof note === 'string' ? note.trim() : ''

    settleRecord(approvalId, outcome, actor, trimmedNote || null)
    // Dismiss any pending Desktop WebUI card if this ran in concurrent mode
    adapter.cancelForwardedRequests?.(rec.requestRef, `Answered by ${actor}`)

    // Atomic "Reject & Steer": reject the dangerous call first, then wake next step with guidance!
    let steered = false
    if (outcome === 'rejected' && trimmedNote.length > 0) {
      try {
        await adapter.sendSteer(rec.sessionId, `[Remote Approval Feedback] ${trimmedNote}`)
        steered = true
      } catch {
        steered = false
      }
    }

    return {
      ok: true,
      approvalId,
      sessionId: rec.sessionId,
      outcome,
      steered,
    }
  }

  function settleRecord(approvalId, outcome, decidedBy, note) {
    const rec = pending.get(approvalId)
    if (!rec) return
    pending.delete(approvalId)

    if (rec.timer) clearTimeout(rec.timer)
    if (rec.signal && rec.onAbort) {
      rec.signal.removeEventListener?.('abort', rec.onAbort)
    }

    if (typeof rec.resolveWaterfall === 'function') {
      const normalized =
        outcome === 'allowed-once' ||
        outcome === 'rejected' ||
        outcome === 'cancelled' ||
        outcome === 'unavailable'
          ? outcome
          : 'unavailable'
      rec.resolveWaterfall(normalized)
    }

    emit({
      type: 'approval.withdrawn',
      approvalId,
      sessionId: rec.sessionId,
      outcome,
      decidedBy,
      note,
      settledAt: Date.now(),
    })
  }

  function listPending() {
    return Array.from(pending.values()).map(
      ({ resolveWaterfall: _r, timer: _t, signal: _s, onAbort: _a, requestRef: _req, ...pub }) => pub
    )
  }

  function getMode() {
    return mode
  }

  function setMode(nextMode) {
    if (nextMode !== 'companion' && nextMode !== 'takeover' && nextMode !== 'concurrent') {
      return mode
    }
    mode = nextMode
    emit({ type: 'mode.changed', mode })
    return mode
  }

  function dispose() {
    offAdapter?.()
    offWaterfall?.()
    for (const id of Array.from(pending.keys())) {
      settleRecord(id, 'cancelled', 'plugin-dispose', null)
    }
  }

  return {
    decide,
    listPending,
    getMode,
    setMode,
    dispose,
  }
}
