import { ContractError } from '@orkestrel/contract'
import { WebStorage } from '../../../../src/browser/journeys/WebStorage.js'
import { describe, expect, it } from 'vitest'

describe('WebStorage', () => {
	it('grants permissions without replenishing the write quota', () => {
		const storage = new WebStorage({
			reads: false,
			writes: false,
			values: { seed: 'kept' },
			quota: 1,
		})
		expect(() => storage.getItem('seed')).toThrow('getItem')
		storage.permit()
		expect(storage.getItem('seed')).toBe('kept')
		storage.setItem('next', 'accepted')
		storage.permit()
		expect(() => storage.setItem('last', 'refused')).toThrow('No room is left for last')
		expect(storage.length).toBe(2)
		expect(storage.key(0)).toBe('seed')
		storage.removeItem('seed')
		expect(storage.getItem('seed')).toBeNull()
		storage.clear()
		expect(storage.length).toBe(0)
	})

	it('defaults to an empty, permitting, unbounded store', () => {
		for (const storage of [new WebStorage(), new WebStorage({})]) {
			expect(storage.length).toBe(0)
			for (let index = 0; index < 100; index += 1) storage.setItem(`key-${index}`, 'value')
			expect(storage.length).toBe(100)
		}
	})

	it('refuses an invalid quota with the storage sentence', () => {
		for (const quota of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
			expect(() => new WebStorage({ quota })).toThrow(
				new Error('Storage quota must be a non-negative integer'),
			)
		}
		expect(new WebStorage({ quota: 0 }).length).toBe(0)
	})

	it('refuses other invalid options with a ContractError', () => {
		for (const options of [
			{ reads: 'yes' },
			{ writes: 1 },
			{ values: { seed: 1 } },
			{ values: [] },
		]) {
			expect(() => Reflect.construct(WebStorage, [options])).toThrow(ContractError)
		}
	})
})
