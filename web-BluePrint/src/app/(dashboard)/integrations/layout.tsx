import { Role } from '@/entities/auth/types'
import { RoleOnly } from '@/widgets/layout/office-only'

export default function IntegrationsLayout({ children }: { children: React.ReactNode }) {
  return <RoleOnly roles={[Role.SUPER_ADMIN]}>{children}</RoleOnly>
}
