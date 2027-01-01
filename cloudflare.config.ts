import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "bank-fx-monitor",
    compatibilityDate: "2027-01-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./src/worker/index.ts",
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    },
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    env: {
      DB: bindings.d1({ name: "bank-fx-monitor-db" }),
      NOTIFY_HUB: bindings.worker({ worker: "notify-hub" }),
      RETENTION_DAYS: bindings.text("90"),
      CF_ACCESS_TEAM_DOMAIN: bindings.text(""),
      CF_ACCESS_AUD: bindings.text(""),
      DEV_AUTH_BYPASS: bindings.text("false"),
      ENCRYPTION_KEY: bindings.secret(),
      ADMIN_PASSWORD: bindings.secret(),
      SESSION_SECRET: bindings.secret(),
      CRON_SECRET: bindings.secret(),
    },
  },
});
