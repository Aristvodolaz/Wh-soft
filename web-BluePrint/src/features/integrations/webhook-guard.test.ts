import { CONNECTOR_NOT_LINKED, webhookTargetAllowed } from './webhook-guard'

describe('webhook target', () => {
  it('refuses private addresses and does not report a linked connector', () => {
    expect(webhookTargetAllowed('http://127.0.0.1/hook').ok).toBe(false)
    expect(webhookTargetAllowed('http://169.254.169.254/latest').ok).toBe(false)
    expect(webhookTargetAllowed('https://example.com/hook').ok).toBe(true)
    expect(CONNECTOR_NOT_LINKED).toContain('не подключён')
  })
})
