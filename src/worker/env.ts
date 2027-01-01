export interface WorkerEnv {
  DB: D1Database;
  NOTIFY_HUB?: Fetcher;
  RETENTION_DAYS?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  DEV_AUTH_BYPASS?: string;
  ENCRYPTION_KEY?: string;
  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  CRON_SECRET?: string;
}
