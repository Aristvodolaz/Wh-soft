'use client'

import { usePlatformMe } from '@/features/admin/api/use-platform'
import { OrganizationsScreen } from '@/features/admin/components/organizations-screen'

export default function AdminPage() {
  // The layout has already confirmed the grant; this reads the cached result.
  const me = usePlatformMe(true)
  if (!me.data) return null
  return <OrganizationsScreen me={me.data} />
}
