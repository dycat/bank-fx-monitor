import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
  timingSafeEqualString,
} from "../src/worker/lib/crypto";

describe("AES-GCM secret encryption", () => {
  const masterKey = "test-master-encryption-key-at-least-32-chars";

  it("encrypts and decrypts secrets with random IVs", async () => {
    const plain = "my-super-secret-smtp-password-!@#";
    const first = await encryptSecret(plain, masterKey);
    const second = await encryptSecret(plain, masterKey);

    expect(first.ciphertext).not.toBe(plain);
    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);

    const decrypted = await decryptSecret(first.ciphertext, first.iv, masterKey);
    expect(decrypted).toBe(plain);
  });

  it("fails to decrypt with a wrong master key", async () => {
    const encrypted = await encryptSecret("top-secret", masterKey);
    await expect(
      decryptSecret(encrypted.ciphertext, encrypted.iv, "wrong-master-key-value"),
    ).rejects.toThrow();
  });

  it("compares strings in constant time and masks secrets safely", async () => {
    expect(await timingSafeEqualString("abc123", "abc123")).toBe(true);
    expect(await timingSafeEqualString("abc123", "abc124")).toBe(false);
    expect(await timingSafeEqualString("short", "much-longer")).toBe(false);

    expect(maskSecret("abcdef123456")).toBe("ab••••56");
    expect(maskSecret("abc")).toBe("••••");
  });
});
