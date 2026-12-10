import { ContractError } from '@orkestrel/contract'
import { createServer } from 'node:net'
import { Loopback } from '../../../src/server/Loopback.js'
import { describe, expect, it } from 'vitest'

describe('Loopback', () => {
	it('shares one shutdown promise and accepts an unstarted server', async () => {
		const server = createServer()
		const loopback = new Loopback(server, { port: 41234 })
		expect(loopback.port).toBe(41234)
		expect(loopback.url).toBe('http://127.0.0.1:41234')
		const first = loopback.destroy()
		expect(loopback.destroy()).toBe(first)
		await expect(first).resolves.toBeUndefined()
		expect(server.listening).toBe(false)
	})

	it('accepts the bounds of the port range', () => {
		expect(new Loopback(createServer(), { port: 1 }).port).toBe(1)
		expect(new Loopback(createServer(), { port: 65535 }).port).toBe(65535)
	})

	it('refuses a port outside 1 through 65535 with a ContractError', () => {
		expect(() => new Loopback(createServer(), { port: 0 })).toThrow(ContractError)
		expect(() => new Loopback(createServer(), { port: 65536 })).toThrow(ContractError)
		expect(() => new Loopback(createServer(), { port: -1 })).toThrow(ContractError)
		expect(() => new Loopback(createServer(), { port: 1.5 })).toThrow(ContractError)
	})

	it('refuses missing or invalid options with a ContractError', () => {
		for (const options of [undefined, null, 41234, {}, { port: '41234' }, { port: undefined }]) {
			expect(() => Reflect.construct(Loopback, [createServer(), options])).toThrow(ContractError)
		}
	})
})
