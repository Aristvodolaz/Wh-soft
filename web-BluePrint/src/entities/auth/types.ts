export enum Role {
  SUPER_ADMIN = 'SUPER_ADMIN',
  WAREHOUSE_ADMIN = 'WAREHOUSE_ADMIN',
  MANAGER = 'MANAGER',
  WORKER = 'WORKER',
  ANALYST = 'ANALYST',
}

export const ROLE_LABELS: Record<Role, string> = {
  [Role.SUPER_ADMIN]: 'Главный администратор',
  [Role.WAREHOUSE_ADMIN]: 'Администратор склада',
  [Role.MANAGER]: 'Менеджер',
  [Role.WORKER]: 'Рабочий',
  [Role.ANALYST]: 'Аналитик',
}

export interface LoginDto {
  email: string
  password: string
  tenantSlug: string
  /** Second factor, sent after the server answered TWO_FACTOR_REQUIRED. */
  code?: string
}

export interface TwoFactorStatus {
  available: boolean
  enabled: boolean
  required: boolean
  recoveryCodesLeft: number
}

export interface MobilePinLoginDto {
  email: string
  pin: string
  tenantSlug: string
}

export interface TokenResponse {
  accessToken: string
  /** Android only. Web gets the refresh token as an HttpOnly cookie, never in JSON (R-02). */
  refreshToken?: string
  role: Role
  expiresIn: number
}

/** Decoded JWT payload */
export interface UserPayload {
  sub: string // userId
  email: string
  role: Role
  tenantId: string
  tenantSlug: string
  iat: number
  exp: number
}
