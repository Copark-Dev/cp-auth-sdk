// Backend JWT verification helper. Lives in product backends
// (Next.js middleware, Express routes, ...) to verify cp-auth-issued
// access_tokens before honoring API calls.
//
// cp-auth issues ES256 session JWTs and publishes the verification keys via JWKS.

import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

const DEFAULT_ISSUER = "https://auth.cp-platform.com";
const DEFAULT_JWKS_URL =
  "https://auth.cp-platform.com/.well-known/jwks.json";
const DEFAULT_AUDIENCE = "authenticated";

export type CpJwtVerifyOptions = {
  /** Defaults to the production cp-auth issuer. */
  issuer?: string;
  /** Defaults to the production cp-auth JWKS endpoint. */
  jwksUrl?: string;
  /** Defaults to "authenticated". */
  audience?: string;
};

export type CpVerifiedToken = {
  /** The user's stable cp-auth identifier. */
  cpUserId: string;
  email: string | null;
  phone: string | null;
  payload: JWTPayload;
};

// One key set per URL: each keeps its own cache and refetch cooldown, so a
// process that serves two environments does not refetch on every switch.
const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getKeySet(jwksUrl: string) {
  let keySet = keySets.get(jwksUrl);
  if (!keySet) {
    keySet = createRemoteJWKSet(new URL(jwksUrl));
    keySets.set(jwksUrl, keySet);
  }
  return keySet;
}

/**
 * Verify a cp-auth access token. Throws on tamper / expiry / wrong issuer.
 * Returns the cp-platform user_id along with the raw payload — backends
 * typically use cpUserId to look up their own internal user (e.g.
 * `SELECT id FROM profiles WHERE cp_user_id = ?`).
 */
export async function verifyCpJwt(
  token: string,
  opts: CpJwtVerifyOptions = {},
): Promise<CpVerifiedToken> {
  const jwksUrl = opts.jwksUrl ?? DEFAULT_JWKS_URL;
  const issuer = opts.issuer ?? DEFAULT_ISSUER;
  const audience = opts.audience ?? DEFAULT_AUDIENCE;

  const { payload } = await jwtVerify(token, getKeySet(jwksUrl), {
    issuer,
    audience,
    algorithms: ["ES256"],
    // jose checks `exp` only when present; a token without one would never expire.
    requiredClaims: ["exp"],
  });

  const sub = typeof payload.sub === "string" ? payload.sub : null;
  if (!sub) throw new Error("JWT missing sub claim");

  return {
    cpUserId: sub,
    email: typeof payload.email === "string" ? payload.email : null,
    phone: typeof payload.phone === "string" ? payload.phone : null,
    payload,
  };
}
