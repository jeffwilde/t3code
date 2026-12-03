/** A synthetic ES256 key and token generator for local tests; it does not handle real keys. */
export function generateSigningKey(kid: string): Promise<JsonWebKey & { kid: string }>;
export function publicJwk(jwk: JsonWebKey & { kid: string }): JsonWebKey & { kid: string };
export function signAccessToken(
  claims: Record<string, unknown>,
  jwk: JsonWebKey & { kid: string },
): Promise<string>;
