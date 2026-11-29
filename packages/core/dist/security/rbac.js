/**
 * Fail-Closed RBAC Route Permission Registry
 * Every `/api/v1/*` mobile endpoint MUST declare its minimum required device level (1 | 2 | 3).
 * Any unclassified `/api/v1/*` route is rejected fail-closed with 403 `permission_unclassified`.
 */

const EXACT_ROUTES = [
  { method: 'GET', path: '/api/v1/me', level: 1 },
  { method: 'GET', path: '/api/v1/ping', level: 1 },
  { method: 'GET', path: '/api/v1/models', level: 1 },
  { method: 'GET', path: '/api/v1/sessions', level: 1 },
  { method: 'GET', path: '/api/v1/sessions/search', level: 1 },
  { method: 'POST', path: '/api/v1/sessions', level: 2 },
  { method: 'GET', path: '/api/v1/stream', level: 1 },
  { method: 'GET', path: '/api/v1/approvals', level: 1 },
  { method: 'GET', path: '/api/v1/questions', level: 1 },
  { method: 'POST', path: '/api/v1/mode', level: 3 },
]

const PATTERN_ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/sessions\/[^/]+\/events$/, level: 1 },
  { method: 'GET', pattern: /^\/api\/v1\/sessions\/[^/]+\/changes$/, level: 1 },
  { method: 'GET', pattern: /^\/api\/v1\/sessions\/[^/]+\/state$/, level: 1 },
  { method: 'POST', pattern: /^\/api\/v1\/sessions\/[^/]+\/followup$/, level: 2 },
  { method: 'POST', pattern: /^\/api\/v1\/sessions\/[^/]+\/steer$/, level: 2 },
  { method: 'POST', pattern: /^\/api\/v1\/sessions\/[^/]+\/cancel$/, level: 2 },
  { method: 'POST', pattern: /^\/api\/v1\/sessions\/[^/]+\/queue$/, level: 2 },
  { method: 'POST', pattern: /^\/api\/v1\/sessions\/[^/]+\/model$/, level: 2 },
  { method: 'POST', pattern: /^\/api\/v1\/sessions\/[^/]+\/permission$/, level: 3 },
  { method: 'POST', pattern: /^\/api\/v1\/approvals\/[^/]+\/decide$/, level: 3 },
  { method: 'POST', pattern: /^\/api\/v1\/questions\/[^/]+\/answer$/, level: 3 },
]

export function requiredLevelForRoute(method, pathname) {
  const upper = String(method || 'GET').toUpperCase()
  for (const r of EXACT_ROUTES) {
    if (r.method === upper && r.path === pathname) return r.level
  }
  for (const r of PATTERN_ROUTES) {
    if (r.method === upper && r.pattern.test(pathname)) return r.level
  }
  return 'unknown'
}

export function checkRoutePermission(device, method, pathname) {
  const required = requiredLevelForRoute(method, pathname)
  if (required === 'unknown') {
    return { allowed: false, status: 403, error: 'permission_unclassified', required: null }
  }
  const actual = Number(device?.level ?? 0)
  if (actual < required) {
    return {
      allowed: false,
      status: 403,
      error: `insufficient_level_requires_L${required}`,
      required,
    }
  }
  return { allowed: true, required }
}
