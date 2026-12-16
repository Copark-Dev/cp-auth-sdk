import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { verifyCpJwt } from "../dist/jwt.js";

const ISSUER = "https://auth.cp-platform.com";
const KID = "test-session-key";
const { privateKey, publicKey } = await generateKeyPair("ES256");
const jwk = { ...await exportJWK(publicKey), alg: "ES256", kid: KID, use: "sig" };

let jwksUrl;
const server = createServer((req, res) => {
  if (req.url !== "/.well-known/jwks.json") {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ keys: [jwk] }));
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
