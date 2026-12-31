import { readFileSync } from 'fs'
import { join } from 'path'
import { ZoneType } from '../types'

it('offers exactly the zone types the server accepts', () => {
  const entity = readFileSync(
    join(process.cwd(), '../backend-BluePrint/src/modules/warehouse/domain/entities/zone.entity.ts'),
    'utf8',
  )
  const body = entity.match(/export enum ZoneType \{([^}]*)\}/)![1]
  const server = [...body.matchAll(/'(\w+)'/g)].map((m) => m[1])
  expect(Object.values(ZoneType).sort()).toEqual(server.sort())
})
