/** Sign-ins this phone started. Their sign-in page opens by itself once the host returns it. */
const flows = new Set<string>();

export function openSignInPageWhenReady(flowId: string | null | undefined): void {
  if (flowId) flows.add(flowId);
}

/** True once per started flow: the first screen that sees its page opens it. */
export function takeSignInPageAutoOpen(flowId: string | null | undefined): boolean {
  return flowId ? flows.delete(flowId) : false;
}
