'use client'

import '@/shared/lib/zod-ru'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ReactQueryDevtools } from '@tanstack/react-query-devtools'
import { Toaster } from 'react-hot-toast'
import { useEffect, useState } from 'react'
import { registerAuthQueryClient } from '@/features/auth/store/auth-store'
import { startWebSession } from '@/features/auth/session'
import { useThemeStore } from '@/shared/store/theme-store'

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30 * 1000, // 30 seconds
            retry: (failureCount, error: unknown) => {
              const status = (error as { response?: { status?: number } })?.response?.status
              if (status === 401 || status === 403 || status === 404) return false
              return failureCount < 2
            },
          },
          mutations: {
            retry: false,
          },
        },
      })
  )
  registerAuthQueryClient(queryClient)

  useEffect(() => {
    registerAuthQueryClient(queryClient)
  }, [queryClient])

  // Silent refresh from the HttpOnly cookie: the access token lives only in memory (R-02).
  useEffect(() => {
    startWebSession()
  }, [])

  // One place applies the theme class, so every section (dashboard and micro) follows the toggle.
  const theme = useThemeStore((s) => s.theme)
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
  }, [theme])

  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <Toaster
        position="top-right"
        toastOptions={{
          duration: 4000,
          style: {
            fontFamily: 'DM Sans, system-ui, sans-serif',
            fontSize: '14px',
          },
          success: {
            iconTheme: { primary: '#22C55E', secondary: '#fff' },
          },
          error: {
            iconTheme: { primary: '#EF4444', secondary: '#fff' },
          },
        }}
      />
      {process.env.NEXT_PUBLIC_ENABLE_RQ_DEVTOOLS === 'true' && (
        <ReactQueryDevtools initialIsOpen={false} buttonPosition="bottom-left" />
      )}
    </QueryClientProvider>
  )
}
