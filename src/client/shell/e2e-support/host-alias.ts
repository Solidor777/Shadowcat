/** The prefix of the Chromium switch that maps a host name to an address inside the browser. */
const RESOLVER_RULES_PREFIX = "--host-resolver-rules=";

/** A hostname that is not loopback, so a browser treats an `http://` page on it as NOT a secure
 * context, exactly as it does for a LAN address. `hostResolverArg` maps it to the LAN test server,
 * so the origin is genuinely insecure with no network setup on any CI OS. Only the browser
 * resolves it; Node-side requests go through `resolveAliasedUrl`. */
export const LAN_HOST = "shadowcat.test";

/**
 * Builds the Chromium switch that makes the browser resolve `host` to `address`.
 * @param host The alias host name.
 * @param address The address the alias stands for.
 * @returns The command-line switch.
 * @example
 * ```ts
 * hostResolverArg("shadowcat.test", "192.0.2.1"); // "--host-resolver-rules=MAP shadowcat.test 192.0.2.1"
 * ```
 */
export function hostResolverArg(host: string, address: string): string {
  return `${RESOLVER_RULES_PREFIX}MAP ${host} ${address}`;
}

/**
 * Rewrites `url`'s host to the address a `hostResolverArg` switch in `args` maps it to, so a
 * Node-side request reaches the server the browser reaches through the alias. Inverse of
 * `hostResolverArg`; a URL whose host no switch maps is returned unchanged.
 * @param url The URL a project's browser is pointed at.
 * @param args The project's browser launch arguments.
 * @returns The URL with an aliased host replaced by its address.
 * @example
 * ```ts
 * const args = [hostResolverArg("shadowcat.test", "192.0.2.1")];
 * resolveAliasedUrl("http://shadowcat.test:32001", args); // "http://192.0.2.1:32001/"
 * ```
 */
export function resolveAliasedUrl(url: string, args: readonly string[]): string {
  const parsed = new URL(url);
  for (const arg of args) {
    if (!arg.startsWith(RESOLVER_RULES_PREFIX)) continue;
    const [verb, host, address] = arg.slice(RESOLVER_RULES_PREFIX.length).split(" ");
    if (verb === "MAP" && host === parsed.hostname && address !== undefined) {
      parsed.hostname = address;
      return parsed.toString();
    }
  }
  return url;
}
