// AES-256-GCM encryption of the report payload, with a PBKDF2-derived key.
// The output format is decrypted in-browser by public/assets/app.js using the
// exact same parameters (PBKDF2/SHA-256 -> AES-GCM). Keep the two in sync.

import { createCipheriv, pbkdf2Sync, randomBytes, createHash } from "node:crypto";

export function sha256Hex(str) {
  return createHash("sha256").update(str, "utf8").digest("hex");
}

/**
 * Encrypt a JS value with a password.
 * @param {unknown} payload  JSON-serializable value.
 * @param {string} password  Plaintext password.
 * @param {number} iterations  PBKDF2 iteration count (must match the browser).
 * @returns {object} Self-describing envelope, safe to publish.
 */
export function encryptPayload(payload, password, iterations) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = pbkdf2Sync(password, salt, iterations, 32, "sha256");

  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    v: 1,
    kdf: {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations,
      salt: salt.toString("base64"),
    },
    cipher: {
      name: "AES-GCM",
      iv: iv.toString("base64"),
    },
    // Fast-reject verifier (UX only). Real integrity = the GCM auth tag.
    verifier: sha256Hex(password),
    // Ciphertext with the 16-byte GCM auth tag appended (WebCrypto expects it
    // concatenated on decrypt).
    ct: Buffer.concat([ct, tag]).toString("base64"),
  };
}
