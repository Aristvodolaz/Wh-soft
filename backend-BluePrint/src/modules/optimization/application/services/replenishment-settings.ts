export interface ReplenishmentAutoConfig {
  enabled: boolean;
  intervalMs: number;
}

/** Off unless REPLENISHMENT_AUTO_ENABLED=1; interval defaults to 15 minutes. */
export function replenishmentAutoConfig(
  env: NodeJS.ProcessEnv = process.env,
): ReplenishmentAutoConfig {
  const n = Number(env.REPLENISHMENT_AUTO_INTERVAL_MS);
  return {
    enabled: env.REPLENISHMENT_AUTO_ENABLED === '1' || env.REPLENISHMENT_AUTO_ENABLED === 'true',
    intervalMs: Number.isFinite(n) && n >= 60_000 ? n : 15 * 60_000,
  };
}

/** Saved per warehouse. The environment variable is the switch of the whole server and wins when it is off. */
export interface ReplenishmentSettings {
  autoEnabled: boolean;
  leadTimeHours: number;
  safetyHours: number;
}

export interface ReplenishmentSettingsView extends ReplenishmentSettings {
  /** False: automatic replenishment is off on the server, whatever the warehouse chose. */
  serverEnabled: boolean;
  intervalMinutes: number;
}

export const DEFAULT_SETTINGS: ReplenishmentSettings = {
  autoEnabled: true,
  leadTimeHours: 24,
  safetyHours: 12,
};
