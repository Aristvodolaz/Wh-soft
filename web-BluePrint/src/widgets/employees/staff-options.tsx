import type { TaskType } from '@/entities/task/types'
import type { StaffLoad } from '@/features/employees/api/use-workload'

type Person = Pick<StaffLoad, 'userId' | 'name'> & Partial<StaffLoad>

/** Free people on shift first; without load data (plan without the workforce module) only names. */
function label(s: Person, type?: TaskType): string {
  if (!s.allowedTypes) return s.name
  if (type ? !s.allowedTypes.includes(type) : !s.allowedTypes.length)
    return `${s.name} — нет права на ${type ? 'это задание' : 'задания'}`
  const state = s.shiftEnd ? `на смене, загрузка ${s.loadPct ?? 0}%` : 'вне смены'
  return `${s.name} — ${state}, задач: ${s.tasks ?? 0}`
}

const order = (s: Person) => (s.shiftEnd ? (s.loadPct ?? 0) : 1000)

/** Options of an employee Select. `type`: people who may not finish it are shown but cannot be chosen. */
export function StaffOptions({ staff, type }: { staff?: Person[]; type?: TaskType }) {
  return (
    <>
      {[...(staff ?? [])]
        .sort((a, b) => order(a) - order(b))
        .map((s) => (
          <option
            key={s.userId}
            value={s.userId}
            disabled={!!s.allowedTypes && (type ? !s.allowedTypes.includes(type) : !s.allowedTypes.length)}
          >
            {label(s, type)}
          </option>
        ))}
    </>
  )
}
