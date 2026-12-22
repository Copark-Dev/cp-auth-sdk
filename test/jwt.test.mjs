import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { UnsecuredJWT, exportJWK, exportSPKI, generateKeyPair, SignJWT } from "jose";
import { verifyCpJwt } from "../dist/jwt.js";

const ISSUER = "https://auth.cp-platform.com";
const KID = "test-session-key";
const { privateKey, publicKey } = await generateKeyPair("ES256");
const jwk = { ...await exportJWK(publicKey), alg: "ES256", kid: KID, use: "sig" };

let jwksUrl;
let jwksRequests = 0;
let publishedKeys = [jwk];
const server = createServer((req, res) => {
  jwksRequests += 1;
  if (req.url.split("?")[0] !== "/.well-known/jwks.json") {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ keys: publishedKeys }));
});

before(async () => {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  jwksUrl = `http://127.0.0.1:${server.address().port}/.well-known/jwks.json`;
});
after(() => new Promise((resolve) => server.close(resolve)));

function sign(issuer, kid = KID) {
  return new SignJWT({ email: "session@example.test" })
    .setProtectedHeader({ alg: "ES256", kid })
    .setIssuer(issuer)
    .setAudience("authenticated")
    .setSubject("session-user")
    .setExpirationTime("1h")
    .sign(privateKey);
}

test("accepts the CP Auth issuer and matches a registered kid", async () => {
  const verified = await verifyCpJwt(await sign(ISSUER), { jwksUrl });
  assert.equal(verified.cpUserId, "session-user");
  assert.equal(verified.email, "session@example.test");
});

test("rejects the former issuer with the same signing key and kid", async () => {
  const token = await sign("https://old.supabase.co/auth/v1");
  await assert.rejects(verifyCpJwt(token, { jwksUrl }), { code: "ERR_JWT_CLAIM_VALIDATION_FAILED", claim: "iss" });
});

test("rejects an unregistered kid", async () => {
  const token = await sign(ISSUER, "unknown-key");
  await assert.rejects(verifyCpJwt(token, { jwksUrl }), { code: "ERR_JWKS_NO_MATCHING_KEY" });
});

test("an invalid JWKS URL cannot reuse the previously cached verifier", async () => {
  const token = await sign(ISSUER);
  await verifyCpJwt(token, { jwksUrl });
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(verifyCpJwt(token, { jwksUrl: "invalid-url" }), TypeError);
  }
});

/** Fresh URL per test so each one starts with an empty JWKS cache. */
const freshJwksUrl = (name) => `${jwksUrl}?test=${name}`;

function claims(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return { iss: ISSUER, aud: "authenticated", sub: "session-user", exp: now + 3600, ...overrides };
}

const signClaims = (payload, key = privateKey, header = {}) =>
  new SignJWT(payload).setProtectedHeader({ alg: "ES256", kid: KID, ...header }).sign(key);

test("returns null for absent optional claims and exposes the payload", async () => {
  const payload = claims({ phone: "+820000000000" });
  const verified = await verifyCpJwt(await signClaims(payload), { jwksUrl });
  assert.equal(verified.email, null);
  assert.equal(verified.phone, "+820000000000");
  assert.deepEqual(verified.payload, payload);
});

test("rejects expired tokens, other audiences and missing subjects", async () => {
  const past = Math.floor(Date.now() / 1000) - 1;
  await assert.rejects(verifyCpJwt(await signClaims(claims({ exp: past })), { jwksUrl }), { code: "ERR_JWT_EXPIRED" });
  await assert.rejects(verifyCpJwt(await signClaims(claims({ aud: "some-client" })), { jwksUrl }), { claim: "aud" });
  await assert.rejects(verifyCpJwt(await signClaims(claims({ sub: undefined })), { jwksUrl }), /missing sub claim/);
  const other = await verifyCpJwt(await signClaims(claims({ aud: "some-client" })), { jwksUrl, audience: "some-client" });
  assert.equal(other.cpUserId, "session-user");
});

test("rejects tokens that never expire", async () => {
  await assert.rejects(verifyCpJwt(await signClaims(claims({ exp: undefined })), { jwksUrl }), { claim: "exp" });
});

test("rejects tampering and keys that were never published", async () => {
  const [header, , signature] = (await signClaims(claims())).split(".");
  const forged = Buffer.from(JSON.stringify(claims({ sub: "someone-else" }))).toString("base64url");
  await assert.rejects(verifyCpJwt(`${header}.${forged}.${signature}`, { jwksUrl }), { code: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED" });
  const attacker = await generateKeyPair("ES256");
  await assert.rejects(verifyCpJwt(await signClaims(claims(), attacker.privateKey), { jwksUrl }), { code: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED" });
});

test("rejects algorithm confusion with the public key and unsigned tokens", async () => {
  const spki = await exportSPKI(publicKey);
  for (const secret of [spki, JSON.stringify(jwk), jwk.x]) {
    const token = await signClaims(claims(), new TextEncoder().encode(secret), { alg: "HS256" });
    await assert.rejects(verifyCpJwt(token, { jwksUrl }), { code: "ERR_JOSE_ALG_NOT_ALLOWED" });
  }
  const unsigned = new UnsecuredJWT(claims()).encode();
  await assert.rejects(verifyCpJwt(unsigned, { jwksUrl }));
});

test("accepts any published key and fetches the key set once", async () => {
  const next = await generateKeyPair("ES256", { extractable: true });
  publishedKeys = [jwk, { ...await exportJWK(next.publicKey), alg: "ES256", kid: "next-key", use: "sig" }];
  const url = freshJwksUrl("rotation");
  const before = jwksRequests;
  await verifyCpJwt(await signClaims(claims()), { jwksUrl: url });
  await verifyCpJwt(await signClaims(claims(), next.privateKey, { kid: "next-key" }), { jwksUrl: url });
  assert.equal(jwksRequests - before, 1);
  publishedKeys = [jwk];
});

test("alternating between two environments keeps both key sets cached", async () => {
  const urls = [freshJwksUrl("env-a"), freshJwksUrl("env-b")];
  const token = await signClaims(claims());
  const before = jwksRequests;
  for (let i = 0; i < 10; i++) await verifyCpJwt(token, { jwksUrl: urls[i % 2] });
  assert.equal(jwksRequests - before, 2);
});

test("an unreachable key set rejects instead of accepting", async () => {
  await assert.rejects(verifyCpJwt(await signClaims(claims()), { jwksUrl: jwksUrl.replace("jwks.json", "missing") }));
});
