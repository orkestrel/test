import type { Server } from 'node:net'
import type { LoopbackInterface, LoopbackOptions } from './types.js'
import { isFunction, isSafeInteger, requiredOption, resolveOptionFields } from '@orkestrel/contract'

/**
 * Owns the bound origin, assigned port, and shutdown promise behind a loopback projection.
 *
 * @example
 * ```ts
 * import { createServer } from 'node:net'
 * import { Loopback } from '@orkestrel/test/server'
 *
 * const loopback = new Loopback(createServer(), { port: 41234 })
 * loopback.url // 'http://127.0.0.1:41234'
 * await loopback.destroy()
 * ```
 */
export class Loopback implements LoopbackInterface {
	readonly #server: Server
	readonly #port: number
	readonly #url: string
	#destruction: Promise<void> | undefined

	constructor(server: Server, options: LoopbackOptions) {
		const { port } = resolveOptionFields(options, {
			port: requiredOption(
				(value): value is number => isSafeInteger(value) && value >= 1 && value <= 65535,
				{
					limit: 'an integer from 1 through 65535',
				},
			),
		})
		this.#server = server
		this.#port = port
		this.#url = `http://127.0.0.1:${port}`
	}

	get url(): string {
		return this.#url
	}

	get port(): number {
		return this.#port
	}

	destroy(): Promise<void> {
		this.#destruction ??= new Promise<void>((resolve, reject) => {
			if ('closeAllConnections' in this.#server && isFunction(this.#server.closeAllConnections)) {
				this.#server.closeAllConnections()
			}
			this.#server.close((error) => {
				if (error === undefined || ('code' in error && error.code === 'ERR_SERVER_NOT_RUNNING')) {
					resolve()
				} else {
					reject(error)
				}
			})
		})
		return this.#destruction
	}
}
