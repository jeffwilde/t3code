import { oauthCallbackUrl } from "@t3tools/shared/oauthCallback";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

const httpsWithoutCredentials = (url: URL) =>
  url.protocol === "https:" && url.username === "" && url.password === "";

/**
 * The redirect and state of an OAuth authorization page that sends the browser back to a loopback
 * address, for any provider. `undefined` when the page is not one.
 */
export function loopbackAuthorization(
  authorizationUrl: string,
): { readonly redirectUri: string; readonly state: string } | undefined {
  try {
    if (authorizationUrl.length > 16_384) return undefined;
    const url = new URL(authorizationUrl);
    if (!httpsWithoutCredentials(url) || url.hash) return undefined;
    const redirects = url.searchParams.getAll("redirect_uri");
    const states = url.searchParams.getAll("state");
    if (redirects.length !== 1 || states.length !== 1) return undefined;
    const redirect = new URL(redirects[0]!);
    const state = states[0]!;
    if (
      redirect.protocol !== "http:" ||
      !LOOPBACK_HOSTS.has(redirect.hostname) ||
      redirect.username ||
      redirect.password ||
      !/^[\w.~-]{8,512}$/u.test(state)
    ) {
      return undefined;
    }
    return { redirectUri: redirects[0]!, state };
  } catch {
    return undefined;
  }
}

export const isLoopbackAuthorization = (authorizationUrl: string) =>
  loopbackAuthorization(authorizationUrl) !== undefined;

/** The loopback redirect a page load is, when it answers this sign-in. */
export function loopbackCallbackFromNavigation(
  authorizationUrl: string,
  navigationUrl: string,
): string | undefined {
  const request = loopbackAuthorization(authorizationUrl);
  if (request === undefined) return undefined;
  try {
    return oauthCallbackUrl(navigationUrl, request.redirectUri, request.state).toString();
  } catch {
    return undefined;
  }
}

/**
 * What an in-app page load may do during a sign-in: a loopback redirect that answers it goes back to
 * the host, other https pages load, everything else stops.
 */
export function providerSignInNavigation(
  authorizationUrl: string,
  navigationUrl: string,
):
  | { readonly action: "complete"; readonly callbackUrl: string }
  | { readonly action: "allow" }
  | { readonly action: "block" } {
  const callbackUrl = loopbackCallbackFromNavigation(authorizationUrl, navigationUrl);
  if (callbackUrl !== undefined) return { action: "complete", callbackUrl };
  try {
    return httpsWithoutCredentials(new URL(navigationUrl))
      ? { action: "allow" }
      : { action: "block" };
  } catch {
    return { action: "block" };
  }
}

/** The one https sign-in page in a host's prompt output. Several or none is not a guess. */
export function providerSignInUrl(output: string): string | undefined {
  const text = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  const matches = text.match(/https:\/\/[^\s<>"']+/g) ?? [];
  const urls = [...new Set(matches.map((value) => value.replace(/[),.;]+$/g, "")))];
  if (urls.length !== 1) return undefined;
  try {
    const url = new URL(urls[0]!);
    return httpsWithoutCredentials(url) ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}
