import { describe, expect, it, vi } from "vitest";
import { bytesToBase64Url } from "../src/worker/lib/crypto";
import {
  clearJwksCacheForTests,
  createSessionToken,
  verifyCloudflareAccessJwt,
  verifySessionToken,
} from "../src/worker/lib/auth";

async function createTestRsaJwt(params: {
  kid: string;
  iss: string;
  aud: string[];
  email: string;
  exp: number;
  nbf?: number;
}) {
  const keyPair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;

  const publicJwk = (await crypto.subtle.exportKey(
    "jwk",
    keyPair.publicKey,
  )) as JsonWebKey & { kid?: string; alg?: string; use?: string };
  publicJwk.kid = params.kid;
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";

  const enc = new TextEncoder();
  const headerB64 = bytesToBase64Url(
    enc.encode(JSON.stringify({ alg: "RS256", kid: params.kid, typ: "JWT" })),
  );
  const payloadB64 = bytesToBase64Url(
    enc.encode(
      JSON.stringify({
        iss: params.iss,
        aud: params.aud,
        email: params.email,
        exp: params.exp,
        nbf: params.nbf ?? params.exp - 3600,
      }),
    ),
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    enc.encode(signingInput),
  );
  const token = `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`;

  return { token, jwks: { keys: [publicJwk] } };
}

describe("Cloudflare Access JWT verification", () => {
  it("verifies a valid RS256 Cloudflare Access JWT using team JWKS", async () => {
    clearJwksCacheForTests();
    const teamDomain = "https://demo-team.cloudflareaccess.com";
    const aud = "test-aud-tag-12345";
    const nowSec = Math.floor(Date.now() / 1000);

    const { token, jwks } = await createTestRsaJwt({
      kid: "kid-1",
      iss: teamDomain,
      aud: [aud],
      email: "owner@example.com",
      exp: nowSec + 300,
    });

    const mockFetch = vi.fn(
      async () =>
        new Response(JSON.stringify(jwks), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );

    const result = await verifyCloudflareAccessJwt(
      token,
      teamDomain,
      aud,
      mockFetch as unknown as typeof fetch,
    );

    expect(result).toEqual({
      valid: true,
      email: "owner@example.com",
    });
    expect(mockFetch).toHaveBeenCalledWith(
      `${teamDomain}/cdn-cgi/access/certs`,
      expect.anything(),
    );
  });

  it("rejects JWT with wrong audience or expired timestamp", async () => {
    clearJwksCacheForTests();
    const teamDomain = "https://demo-team.cloudflareaccess.com";
    const nowSec = Math.floor(Date.now() / 1000);

    const wrongAud = await createTestRsaJwt({
      kid: "kid-wrong-aud",
      iss: teamDomain,
      aud: ["other-aud"],
      email: "owner@example.com",
      exp: nowSec + 300,
    });
    const fetchWrongAud = vi.fn(
      async () => new Response(JSON.stringify(wrongAud.jwks), { status: 200 }),
    );
    const res1 = await verifyCloudflareAccessJwt(
      wrongAud.token,
      teamDomain,
      "expected-aud",
      fetchWrongAud as unknown as typeof fetch,
    );
    expect(res1.valid).toBe(false);

    clearJwksCacheForTests();
    const expired = await createTestRsaJwt({
      kid: "kid-expired",
      iss: teamDomain,
      aud: ["expected-aud"],
      email: "owner@example.com",
      exp: nowSec - 60,
    });
    const fetchExpired = vi.fn(
      async () => new Response(JSON.stringify(expired.jwks), { status: 200 }),
    );
    const res2 = await verifyCloudflareAccessJwt(
      expired.token,
      teamDomain,
      "expected-aud",
      fetchExpired as unknown as typeof fetch,
    );
    expect(res2.valid).toBe(false);
  });
});

describe("Signed admin session cookie", () => {
  it("creates and verifies HMAC-SHA256 session tokens and rejects tampered ones", async () => {
    const secret = "session-signing-secret-at-least-32-chars";
    const token = await createSessionToken("admin", secret, 3600);

    expect(await verifySessionToken(token, secret)).toEqual({
      valid: true,
      subject: "admin",
    });

    expect(await verifySessionToken(`${token}x`, secret)).toEqual({
      valid: false,
    });

    expect(await verifySessionToken(token, "wrong-secret")).toEqual({
      valid: false,
    });
  });
});
