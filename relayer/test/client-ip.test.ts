import { describe, expect, it } from 'vitest'
import { clientIp } from '../src/server'

const req = (xff: string | string[] | undefined, remote = '127.0.0.1') => ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: remote } }) as never

describe('the client address for the limits', () => {
  it('is the socket’s unless the relayer is behind its own proxy', () => {
    expect(clientIp(req('203.0.113.9'), false)).toBe('127.0.0.1')
    expect(clientIp(req(undefined), true)).toBe('127.0.0.1')
  })
  it('behind the proxy: the address it saw, not what the client wrote before it', () => {
    expect(clientIp(req('203.0.113.9'), true)).toBe('203.0.113.9')
    // nginx's $proxy_add_x_forwarded_for appends: a client's own header can't pick its address
    expect(clientIp(req('1.2.3.4, 5.6.7.8, 203.0.113.9'), true)).toBe('203.0.113.9')
    expect(clientIp(req(['1.2.3.4', '203.0.113.9']), true)).toBe('203.0.113.9')
  })
})
