/**
 * Next.js calls register() once per server instance at startup. We start the
 * in-process durable task worker here, but only on the Node.js runtime (never
 * Edge), and never block server readiness on it.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Before any request: a client hanging up mid-request is not an uncaught exception.
  const { quietClientAborts } = await import("@/lib/client-abort");
  quietClientAborts();

  // Audit the environment first and surface every misconfiguration as one loud
  // block — a malformed master key, a bad DATABASE_URL, a typo'd numeric knob.
  // Advisory only: we never crash here, because the setup page must still load.
  const { reportConfig } = await import("@/lib/config/check");
  reportConfig();

  // Tracing, AFTER the audit so its warnings (notably a content-capture request
  // aimed at a third-party endpoint) are already in the log before any exporter
  // exists. No-op unless an OTLP endpoint is configured, and never fatal.
  try {
    const { startTelemetry } = await import("@/lib/telemetry");
    await startTelemetry();
  } catch (e) {
    console.error("[telemetry] failed to start (continuing without it):", e);
  }

  // Bring the schema up to date so self-hosting needs no manual migrate step.
  // Never blocks boot and never rejects: the setup page has to load to surface
  // a problem, and a database that isn't up yet is retried inside runMigrations
  // rather than left for the next restart. The guard here is for the import.
  try {
    const { runMigrations } = await import("@/lib/db/migrate");
    await runMigrations();
  } catch (e) {
    console.error("[db] could not start auto-migration (continuing without it):", e);
  }

  // Guard against a master key that no longer matches the data at rest (e.g. a
  // changed/lost CAPKA_MASTER_KEY). Establishes the check value on first boot.
  // Log loudly but don't crash — the setup/diagnostic page must still load.
  try {
    const { assertMasterKeyConsistent } = await import("@/lib/settings");
    await assertMasterKeyConsistent();
  } catch (e) {
    console.error("[security]", e instanceof Error ? e.message : e);
  }

  const { startWorker } = await import("@/lib/tasks/worker");
  await startWorker();

  // Start the Telegram bot in long-polling mode (no-op if no token configured).
  // Never block startup on it.
  try {
    const { startBot } = await import("@/lib/telegram/bot");
    await startBot();
  } catch (e) {
    console.error("[telegram] failed to start bot polling:", e);
  }
}
