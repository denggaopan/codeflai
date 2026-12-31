// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import { createGitProxyLookup, parseProxyRule } from './git-proxy'

describe('parseProxyRule', () => {
  it('maps each PAC proxy type to the URL scheme curl expects', () => {
    expect(parseProxyRule('PROXY 127.0.0.1:7890')).toBe('http://127.0.0.1:7890')
    expect(parseProxyRule('HTTPS proxy.example.com:443')).toBe('https://proxy.example.com:443')
    expect(parseProxyRule('SOCKS5 127.0.0.1:1080')).toBe('socks5h://127.0.0.1:1080')
    expect(parseProxyRule('SOCKS 127.0.0.1:1080')).toBe('socks4a://127.0.0.1:1080')
  })

  it('uses only the first entry, so a leading DIRECT stays a direct connection', () => {
    expect(parseProxyRule('PROXY a:1; PROXY b:2; DIRECT')).toBe('http://a:1')
    expect(parseProxyRule('DIRECT')).toBeUndefined()
    expect(parseProxyRule('DIRECT; PROXY a:1')).toBeUndefined()
  })

  it('returns undefined for anything it cannot read', () => {
    expect(parseProxyRule('')).toBeUndefined()
    expect(parseProxyRule('QUIC a:1')).toBeUndefined()
  })
})

describe('createGitProxyLookup', () => {
  const url = 'https://git.example.com/team/repo.git'

  it('resolves the system proxy for an https repository', async () => {
    const resolve = vi.fn(async () => 'PROXY 127.0.0.1:7890')

    await expect(createGitProxyLookup(resolve, {})(url)).resolves.toBe('http://127.0.0.1:7890')
    expect(resolve).toHaveBeenCalledWith(url)
  })

  it('leaves Git alone when the environment already names a proxy, in either case', async () => {
    const resolve = vi.fn(async () => 'PROXY 127.0.0.1:7890')

    await expect(createGitProxyLookup(resolve, { HTTPS_PROXY: 'http://corp:8080' })(url)).resolves.toBeUndefined()
    await expect(createGitProxyLookup(resolve, { all_proxy: 'socks5://corp:1080' })(url)).resolves.toBeUndefined()
    expect(resolve).not.toHaveBeenCalled()
    // An empty variable names nothing.
    await expect(createGitProxyLookup(resolve, { HTTP_PROXY: '' })(url)).resolves.toBe('http://127.0.0.1:7890')
  })

  it('does not ask for ssh or local repositories', async () => {
    const resolve = vi.fn(async () => 'PROXY 127.0.0.1:7890')
    const lookup = createGitProxyLookup(resolve, {})

    await expect(lookup('git@github.com:team/repo.git')).resolves.toBeUndefined()
    await expect(lookup('ssh://git@github.com/team/repo.git')).resolves.toBeUndefined()
    expect(resolve).not.toHaveBeenCalled()
  })

  it('never rejects when resolution fails', async () => {
    const lookup = createGitProxyLookup(async () => { throw new Error('no session') }, {})

    await expect(lookup(url)).resolves.toBeUndefined()
  })
})
