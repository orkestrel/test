import type { StorageOptions, WebStorageInterface } from './types.js'
import {
	defaultOption,
	isBoolean,
	isRecord,
	isSafeInteger,
	isString,
	optionalOption,
	optionFaultToError,
	resolveOptionFields,
} from '@orkestrel/contract'
import { buildDenial } from './helpers.js'

/**
 * Owns permissions, values, and quota behind a Web Storage projection.
 *
 * @example
 * ```ts
 * import { WebStorage } from '@orkestrel/test/browser'
 *
 * const storage = new WebStorage({ values: { theme: 'dark' }, quota: 1 })
 * storage.getItem('theme') // 'dark'
 * storage.setItem('theme', 'light')
 * storage.length // 1
 * ```
 */
export class WebStorage implements WebStorageInterface {
	readonly #values: Map<string, string>
	#reads: boolean
	#writes: boolean
	#room: number | undefined

	constructor(options?: StorageOptions) {
		const resolved = resolveOptionFields(
			options,
			{
				values: defaultOption(
					(value): value is Readonly<Record<string, string>> =>
						isRecord(value) && Object.values(value).every(isString),
					{},
					{ limit: 'a record of string values' },
				),
				reads: defaultOption(isBoolean, true),
				writes: defaultOption(isBoolean, true),
				quota: optionalOption((value): value is number => isSafeInteger(value) && value >= 0, {
					limit: 'a non-negative safe integer',
				}),
			},
			{
				refuse: (fault) =>
					fault.key === 'quota'
						? new Error('Storage quota must be a non-negative integer')
						: optionFaultToError(fault),
			},
		)
		this.#values = new Map(Object.entries(resolved.values))
		this.#reads = resolved.reads
		this.#writes = resolved.writes
		this.#room = resolved.quota
	}

	get length(): number {
		if (!this.#reads) throw buildDenial('length')
		return this.#values.size
	}

	permit(): void {
		this.#reads = true
		this.#writes = true
	}

	clear(): void {
		if (!this.#writes) throw buildDenial('clear')
		this.#values.clear()
	}

	getItem(key: string): string | null {
		if (!this.#reads) throw buildDenial('getItem', key)
		return this.#values.get(key) ?? null
	}

	key(index: number): string | null {
		if (!this.#reads) throw buildDenial('key')
		return [...this.#values.keys()][index] ?? null
	}

	removeItem(key: string): void {
		if (!this.#writes) throw buildDenial('removeItem', key)
		this.#values.delete(key)
	}

	setItem(key: string, value: string): void {
		if (!this.#writes) throw buildDenial('setItem', key)
		if (this.#room !== undefined) {
			if (this.#room === 0)
				throw new DOMException(`No room is left for ${key}`, 'QuotaExceededError')
			this.#room -= 1
		}
		this.#values.set(key, value)
	}
}
