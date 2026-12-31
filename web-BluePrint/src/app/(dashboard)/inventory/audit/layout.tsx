import { Role } from '@/entities/auth/types'
import { RoleOnly } from '@/widgets/layout/office-only'

export default function AuditLayout({ children }: { children: React.ReactNode }) {
  return <RoleOnly roles={[Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER]}>{children}</RoleOnly>
}
