import type { AuthUser } from "../../shared/types";
import type { WorkerEnv } from "../env";
import {
  base64UrlToBytes,
  bytesToBase64Url,
  hmacSha256Base64Url,
  timingSafeEqualString,
} from "./crypto";

export const SESSION_COOKIE_NAME = "fx_monitor_session";

interface JwkWithKid extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

interface JwksResponse {
  keys?: JwkWithKid[];
}

interface CachedJwks {
  keys: JwkWithKid[];
  fetchedAtMs: number;
}

const JWKS_TTL_MS = 10 * 60 * 1000;
const jwksCache = new Map<string, CachedJwks>();
const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

export function clearJwksCacheForTests(): void {
  jwksCache.clear();
}

function normalizeTeamDomain(teamDomain: string): string {
  const trimmed = teamDomain.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.startsWith("https://") || trimmed.startsWith("http://")
    ? trimmed
    : `https://${trimmed}`;
}

export function parseCookie(
  cookieHeader: string | null | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

async function fetchJwks(
  teamDomain: string,
  forceRefresh: boolean,
  fetchImpl: typeof fetch,
): Promise<JwkWithKid[]> {
  const now = Date.now();
  const cached = jwksCache.get(teamDomain);
  if (!forceRefresh && cached && now - cached.fetchedAtMs < JWKS_TTL_MS) {
    return cached.keys;
  }

  const certsUrl = `${teamDomain}/cdn-cgi/access/certs`;
  const res = await fetchImpl(certsUrl, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Cloudflare Access certs: HTTP ${res.status}`);
  }
  const data = (await res.json()) as JwksResponse;
  const keys = Array.isArray(data?.keys) ? data.keys : [];
  jwksCache.set(teamDomain, { keys, fetchedAtMs: now });
  return keys;
}

export async function verifyCloudflareAccessJwt(
  token: string,
  teamDomainInput: string,
  expectedAud: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ valid: true; email: string } | { valid: false; reason: string }> {
  const teamDomain = normalizeTeamDomain(teamDomainInput);
  if (!teamDomain || !expectedAud.trim()) {
    return { valid: false, reason: "Cloudflare Access is not configured" };
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return { valid: false, reason: "Malformed JWT" };
  }

  const [headerB64, payloadB64, sigB64] = parts;
  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string | string[];
    exp?: number;
    nbf?: number;
    email?: string;
    sub?: string;
  };

  try {
    header = JSON.parse(textDecoder.decode(base64UrlToBytes(headerB64)));
    payload = JSON.parse(textDecoder.decode(base64UrlToBytes(payloadB64)));
  } catch {
    return { valid: false, reason: "Invalid JWT encoding" };
  }

  if (header.alg !== "RS256" || !header.kid) {
    return { valid: false, reason: "Unsupported JWT algorithm or missing kid" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    return { valid: false, reason: "JWT expired" };
  }
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + 30) {
    return { valid: false, reason: "JWT not yet valid" };
  }

  const iss = typeof payload.iss === "string" ? payload.iss.replace(/\/+$/, "") : "";
  if (iss !== teamDomain) {
    return { valid: false, reason: "JWT issuer mismatch" };
  }

  const audList = Array.isArray(payload.aud)
    ? payload.aud
    : typeof payload.aud === "string"
      ? [payload.aud]
      : [];
  if (!audList.includes(expectedAud.trim())) {
    return { valid: false, reason: "JWT audience mismatch" };
  }

  try {
    let keys = await fetchJwks(teamDomain, false, fetchImpl);
    let jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      keys = await fetchJwks(teamDomain, true, fetchImpl);
      jwk = keys.find((k) => k.kid === header.kid);
    }
    if (!jwk) {
      return { valid: false, reason: "Matching signing key not found" };
    }

    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );

    const verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      base64UrlToBytes(sigB64),
      textEncoder.encode(`${headerB64}.${payloadB64}`),
    );

    if (!verified) {
      return { valid: false, reason: "Invalid JWT signature" };
    }

    return {
      valid: true,
      email: payload.email || payload.sub || "access-user",
    };
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : "JWT verification failed",
    };
  }
}

export async function createSessionToken(
  subject: string,
  secret: string,
  ttlSeconds = 7 * 24 * 3600,
): Promise<string> {
  const payload = {
    sub: subject,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const payloadB64 = bytesToBase64Url(
    textEncoder.encode(JSON.stringify(payload)),
  );
  const sig = await hmacSha256Base64Url(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export async function verifySessionToken(
  token: string,
  secret: string,
): Promise<{ valid: true; subject: string } | { valid: false }> {
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return { valid: false };

  const payloadB64 = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!sig) return { valid: false };

  const expectedSig = await hmacSha256Base64Url(payloadB64, secret);
  const sigMatches = await timingSafeEqualString(sig, expectedSig);
  if (!sigMatches) return { valid: false };

  try {
    const parsed = JSON.parse(
      textDecoder.decode(base64UrlToBytes(payloadB64)),
    ) as { sub?: string; exp?: number };
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      typeof parsed.sub !== "string" ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= nowSec
    ) {
      return { valid: false };
    }
    return { valid: true, subject: parsed.sub };
  } catch {
    return { valid: false };
  }
}

export function getSessionSecret(env: WorkerEnv): string {
  return (env.SESSION_SECRET || env.ENCRYPTION_KEY || env.ADMIN_PASSWORD || "").trim();
}

export function isAccessConfigured(env: WorkerEnv): boolean {
  return Boolean(env.CF_ACCESS_TEAM_DOMAIN?.trim() && env.CF_ACCESS_AUD?.trim());
}

export function isPasswordConfigured(env: WorkerEnv): boolean {
  return Boolean(env.ADMIN_PASSWORD?.trim());
}

export async function authenticateRequest(
  request: Request,
  env: WorkerEnv,
): Promise<AuthUser & { authConfigured: boolean }> {
  const accessEnabled = isAccessConfigured(env);
  const passwordEnabled = isPasswordConfigured(env);
  const devBypass = env.DEV_AUTH_BYPASS === "true";

  if (accessEnabled) {
    const jwt =
      request.headers.get("Cf-Access-Jwt-Assertion") ||
      parseCookie(request.headers.get("Cookie"), "CF_Authorization");

    if (jwt) {
      const verified = await verifyCloudflareAccessJwt(
        jwt,
        env.CF_ACCESS_TEAM_DOMAIN!,
        env.CF_ACCESS_AUD!,
      );
      if (verified.valid) {
        return {
          authenticated: true,
          method: "cloudflare_access",
          email: verified.email,
          accessEnabled,
          passwordEnabled,
          authConfigured: true,
        };
      }
    }
  }

  if (passwordEnabled) {
    const sessionCookie = parseCookie(
      request.headers.get("Cookie"),
      SESSION_COOKIE_NAME,
    );
    const sessionSecret = getSessionSecret(env);
    if (sessionCookie && sessionSecret) {
      const verified = await verifySessionToken(sessionCookie, sessionSecret);
      if (verified.valid) {
        return {
          authenticated: true,
          method: "password_session",
          email: verified.subject,
          accessEnabled,
          passwordEnabled,
          authConfigured: true,
        };
      }
    }
  }

  if (devBypass) {
    return {
      authenticated: true,
      method: "dev_bypass",
      email: "local-dev",
      accessEnabled,
      passwordEnabled,
      authConfigured: true,
    };
  }

  return {
    authenticated: false,
    method: "none",
    email: null,
    accessEnabled,
    passwordEnabled,
    authConfigured: accessEnabled || passwordEnabled,
  };
}
