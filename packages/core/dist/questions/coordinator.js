import crypto from 'node:crypto'

/**
 * Interactive User-Questions & Plan-Review Coordinator for DSH 0.2.x (`user-questions/request`).
 *
 * Mirrors DSH's concurrent dual-surface semantics:
 * - Prepends onto `user-questions/request` waterfall so both Desktop WebUI and Mobile/IM receive
 *   the question card simultaneously.
 * - `NO_PROVIDER` from downstream keeps the request alive for Mobile/IM instead of failing.
 * - First responder wins and automatically cancels/withdraws the other surface.
 * - Supports single-select, multi-select, custom free-text, and `intent.kind === 'plan-review'`.
 */
export function createQuestionCoordinator({ adapter, onEvent }) {
  const pending = new Map() // questionId -> PendingQuestionRecord

  function emit(event) {
    try {
      onEvent?.(event)
    } catch {
      // Isolate listener errors
    }
  }

  const offWaterfall = adapter.registerQuestionAnswerer(async (req, next, scopedAgent) => {
    const agent = req?.agent ?? scopedAgent
    const session = agent?.session ?? null
    const sessionId = session?.id ?? agent?.id ?? 'default'
    const rawQuestions = Array.isArray(req?.questions) ? req.questions : []
    if (rawQuestions.length === 0) return next()

    if (req?.signal?.aborted) {
      throw req.signal.reason instanceof Error
        ? req.signal.reason
        : new Error('ask_user_question aborted')
    }

    const questionId = `qst_${crypto.randomBytes(8).toString('hex')}`
    const publicView = {
      id: questionId,
      sessionId,
      callId: req?.wait?.callId ?? null,
      createdAt: Date.now(),
      questions: rawQuestions.map((q) => {
        const intent =
          q?.intent && typeof q.intent === 'object' && !Array.isArray(q.intent) && q.intent.kind
            ? {
                kind: String(q.intent.kind),
                ...(q.intent.approve ? { approve: String(q.intent.approve) } : {}),
                ...(q.intent.reject ? { reject: String(q.intent.reject) } : {}),
              }
            : undefined
        return {
          id: String(q.id),
          question: String(q.question || ''),
          ...(q.header ? { header: String(q.header) } : {}),
          ...(q.detail ? { detail: String(q.detail) } : {}),
          ...(Array.isArray(q.options) ? { options: q.options } : {}),
          ...(q.multiSelect ? { multiSelect: true } : {}),
          ...(intent ? { intent } : {}),
        }
      }),
    }

    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const reason = req?.signal?.reason
        settleRecord(
          questionId,
          null,
          'signal',
          reason instanceof Error ? reason : new Error('ask_user_question aborted')
        )
      }
      req?.signal?.addEventListener?.('abort', onAbort, { once: true })

      pending.set(questionId, {
        ...publicView,
        rawQuestions,
        requestRef: req,
        resolveWaterfall: resolve,
        rejectWaterfall: reject,
        signal: req?.signal,
        onAbort,
      })

      emit({ type: 'question.requested', question: publicView })

      // Forward concurrently to Desktop WebUI
      Promise.resolve()
        .then(() => next())
        .then(
          (answer) => {
            if (!pending.has(questionId)) return
            settleRecord(questionId, answer, 'desktop-host', null)
          },
          (err) => {
            if (!pending.has(questionId)) return
            if (err?.code === 'NO_PROVIDER') return
            settleRecord(questionId, null, 'downstream-error', err)
          }
        )
    })
  })

  function normalizeAnswers(questions, answers) {
    if (!Array.isArray(answers) || answers.length !== questions.length) return null
    const byId = new Map()
    for (const ans of answers) {
      if (!ans || typeof ans.id !== 'string' || byId.has(ans.id)) return null
      const selected = Array.isArray(ans.selected)
        ? ans.selected.filter((s) => typeof s === 'string')
        : []
      const custom = typeof ans.custom === 'string' && ans.custom.trim() ? ans.custom : undefined
      byId.set(ans.id, {
        id: ans.id,
        selected,
        ...(custom !== undefined ? { custom } : {}),
      })
    }
    if (!questions.every((q) => byId.has(String(q.id)))) return null
    return questions.map((q) => byId.get(String(q.id)))
  }

  async function answer(questionId, { answers, actor = 'mobile' } = {}) {
    const rec = pending.get(questionId)
    if (!rec) {
      return { ok: false, status: 404, error: 'question_not_found_or_already_settled' }
    }
    const normalized = normalizeAnswers(rec.rawQuestions, answers)
    if (!normalized) {
      return { ok: false, status: 400, error: 'invalid_answers_shape' }
    }
    settleRecord(questionId, { answers: normalized }, actor, null)
    adapter.cancelForwardedRequests?.(rec.requestRef, `Answered by ${actor}`)
    return { ok: true, questionId, sessionId: rec.sessionId, answers: normalized }
  }

  function settleRecord(questionId, result, decidedBy, errorToReject) {
    const rec = pending.get(questionId)
    if (!rec) return
    pending.delete(questionId)

    if (rec.signal && rec.onAbort) {
      rec.signal.removeEventListener?.('abort', rec.onAbort)
    }

    if (errorToReject) {
      rec.rejectWaterfall?.(errorToReject)
    } else if (result) {
      rec.resolveWaterfall?.(result)
    }

    emit({
      type: 'question.withdrawn',
      questionId,
      sessionId: rec.sessionId,
      decidedBy,
      settledAt: Date.now(),
    })
  }

  function listPending() {
    return Array.from(pending.values()).map(
      ({
        rawQuestions: _rq,
        requestRef: _ref,
        resolveWaterfall: _res,
        rejectWaterfall: _rej,
        signal: _sig,
        onAbort: _ab,
        ...pub
      }) => pub
    )
  }

  function dispose() {
    offWaterfall?.()
    for (const id of Array.from(pending.keys())) {
      settleRecord(id, null, 'plugin-dispose', new Error('dsh-silkline disposed'))
    }
  }

  return {
    answer,
    listPending,
    dispose,
  }
}
