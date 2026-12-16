/** Public webhook targets only. Private and link-local addresses are refused. */
export function webhookTargetAllowed(raw: string): { ok: true } | { ok: false; reason: string } {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, reason: 'Webhook URL is not valid' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, reason: 'Webhook URL must be http or https' }
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.local') || host === '0.0.0.0' || host === '::1') {
    return { ok: false, reason: 'Webhook URL must not target a local address' }
  }
  if (
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return { ok: false, reason: 'Webhook URL must not target a private address' }
  }
  return { ok: true }
}

export const CONNECTOR_NOT_LINKED = 'Коннектор не подключён. Проверка не выполнялась.'
