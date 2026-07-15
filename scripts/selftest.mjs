// Prove the crypto interop the site depends on: encrypt with node:crypto
// (encrypt.mjs), decrypt with WebCrypto SubtleCrypto (the browser path in app.js).
import { webcrypto } from "node:crypto";
import { encryptPayload } from "./lib/crypto.mjs";

const subtle = webcrypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const PW = "torus-test-password";
const ITER = 250000;

function b64ToBytes(b64) {
  return Uint8Array.from(Buffer.from(b64, "base64"));
}
async function deriveKey(password, salt, iterations) {
  const base = await subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
}

const payload = { hello: "torus", nested: { n: 42, arr: [1, 2, 3] }, money: 1250000 };
const envelope = encryptPayload(payload, PW, ITER);

// correct password
const key = await deriveKey(PW, b64ToBytes(envelope.kdf.salt), envelope.kdf.iterations);
const plain = await subtle.decrypt(
  { name: "AES-GCM", iv: b64ToBytes(envelope.cipher.iv) },
  key,
  b64ToBytes(envelope.ct)
);
const got = JSON.parse(dec.decode(plain));
const ok = JSON.stringify(got) === JSON.stringify(payload);
console.log(ok ? "PASS: encrypt(node) -> decrypt(WebCrypto) round-trips" : "FAIL: mismatch");

// wrong password must throw (GCM auth tag)
let rejected = false;
try {
  const badKey = await deriveKey("wrong", b64ToBytes(envelope.kdf.salt), envelope.kdf.iterations);
  await subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(envelope.cipher.iv) }, badKey, b64ToBytes(envelope.ct));
} catch {
  rejected = true;
}
console.log(rejected ? "PASS: wrong password rejected by auth tag" : "FAIL: wrong password accepted");

process.exit(ok && rejected ? 0 : 1);
