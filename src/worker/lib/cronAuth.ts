import { timingSafeEqualString } from "./crypto";

export async function verifyCronRequest(
  request: Request,
  expectedSecret: string | undefined,
): Promise<{ configured: boolean; authorized: boolean }> {
  const expected = expectedSecret?.trim() ?? "";
  if (!expected) {
    return { configured: false, authorized: false };
  }

  const authHeader = request.headers.get("Authorization") ?? "";
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const provided = (
    bearerMatch?.[1] ||
    request.headers.get("X-Cron-Secret") ||
    ""
  ).trim();

  if (!provided) {
    return { configured: true, authorized: false };
  }

  const authorized = await timingSafeEqualString(provided, expected);
  return { configured: true, authorized };
}

/**
 * Runs daily D1 retention pruning during UTC 03:00-03:09 (Beijing 11:00-11:09)
 * or whenever explicitly forced via query flag.
 */
export function shouldRunDailyPrune(now: Date, forcePrune: boolean): boolean {
  if (forcePrune) return true;
  return now.getUTCHours() === 3 && now.getUTCMinutes() < 10;
}
