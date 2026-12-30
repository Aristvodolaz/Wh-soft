const dev = process.env.NODE_ENV !== 'production'

/** The API, the socket and the assistant may live on another origin; behind the TLS proxy they are 'self'. */
const apiOrigins = [
  process.env.NEXT_PUBLIC_API_URL ?? (dev ? 'http://localhost:3030' : ''),
  process.env.NEXT_PUBLIC_WS_URL ?? (dev ? 'http://localhost:3030' : ''),
  process.env.NEXT_PUBLIC_AI_API_URL || (dev ? 'http://localhost:8000' : ''),
]
  .filter((url) => /^(http|ws)s?:/.test(url))
  .flatMap((url) => {
    const host = new URL(url).host
    return /^(https|wss):/.test(url) ? [`https://${host}`, `wss://${host}`] : [`http://${host}`, `ws://${host}`]
  })

// shortcut: 'unsafe-inline' scripts, because Next puts inline scripts into prerendered pages; a nonce needs every page
// rendered per request. The rest of the policy still blocks foreign scripts, sending data out, framing and form hijack.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  ["connect-src 'self'", ...new Set(apiOrigins)].join(' '),
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ')

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ]
  },
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3030/api/v1'}/:path*`,
      },
    ]
  },
}

export default nextConfig
