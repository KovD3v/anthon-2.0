/**
 * Browser stand-in for `@ai-sdk/gateway` (see next.config.ts).
 *
 * The `ai` package imports the Vercel AI Gateway provider at its top level, so
 * the browser chat engine shipped it (about 11 KB gzipped) although models are
 * only called on the server. In the browser the SDK uses these names only to
 * pick a default provider and to recognise Gateway errors, which a browser
 * never receives. `ai-sdk-browser-stubs.test.ts` fails if the SDK starts to
 * import more.
 */
function serverOnly(..._args: unknown[]): never {
  throw new Error("The AI Gateway provider is only available on the server.");
}

class BrowserGatewayError extends Error {
  static isInstance(_error: unknown): boolean {
    return false;
  }
}

export const createGateway = serverOnly;
export const createGatewayProvider = serverOnly;
export const gateway = new Proxy(serverOnly, {
  get(target, key, receiver) {
    // Let inspection (console, promise checks) read the function itself.
    if (typeof key === "symbol" || key === "then") {
      return Reflect.get(target, key, receiver);
    }
    return serverOnly();
  },
}) as typeof serverOnly & Record<string, typeof serverOnly>;
export const GatewayError = BrowserGatewayError;
export const GatewayAuthenticationError = BrowserGatewayError;
