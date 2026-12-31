/** Chromium's proxy resolution: a URL in, a PAC-style rule list out ("PROXY host:port; DIRECT"). */
export type ProxyResolver = (url: string) => Promise<string>

/** The proxy URL Git should use for a repository, or undefined to leave Git's own setup alone. */
export type GitProxyLookup = (repositoryUrl: string) => Promise<string | undefined>

const PROXY_ENV_NAMES = new Set(['http_proxy', 'https_proxy', 'all_proxy'])

// Chromium resolves hostnames through a SOCKS proxy; socks5h/socks4a make curl do the same.
const SCHEMES: Record<string, string> = { PROXY: 'http', HTTPS: 'https', SOCKS: 'socks4a', SOCKS4: 'socks4a', SOCKS5: 'socks5h' }

/**
 * Turns the first entry of a PAC-style rule list into a proxy URL curl understands. Only the
 * first entry counts: it is the one Chromium itself tries first, and a list that starts with
 * DIRECT means "no proxy for this host" (a bypass rule), which must stay a direct connection.
 */
export function parseProxyRule(rules: string): string | undefined {
  const match = /^\s*([A-Za-z0-9]+)\s+([^\s;]+)/u.exec(rules)
  if (!match) return undefined
  const scheme = SCHEMES[match[1]!.toUpperCase()]
  return scheme ? `${scheme}://${match[2]}` : undefined
}

/**
 * Finds the system proxy for an http(s) clone.
 *
 * Git reads neither the Windows proxy settings nor a PAC file -- only its own `http.proxy`
 * and the HTTP(S)_PROXY variables, which an app started from the Start menu does not inherit
 * from the user's terminal profile. Measured against a 220 MB repository on a machine whose
 * system proxy was on: with the proxy the clone finished, without it the transfer was reset
 * mid-pack ("RPC failed; curl 56 Recv failure: Connection was reset").
 *
 * Returns undefined when the environment already names a proxy (the user's explicit choice
 * wins), for non-http transports, and on any failure. Never rejects.
 */
export const createGitProxyLookup =
  (resolveProxy: ProxyResolver, env: NodeJS.ProcessEnv): GitProxyLookup =>
  async (repositoryUrl) => {
    if (!/^https?:\/\//iu.test(repositoryUrl)) return undefined
    if (Object.entries(env).some(([name, value]) => PROXY_ENV_NAMES.has(name.toLowerCase()) && value)) return undefined
    try {
      return parseProxyRule(await resolveProxy(repositoryUrl))
    } catch {
      return undefined
    }
  }
