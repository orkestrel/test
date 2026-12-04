import type { Server } from 'node:net'
import type { LoopbackInterface } from './types.js'
import { isFunction } from '@orkestrel/contract'

/** Owns the bound origin, assigned port, and shutdown promise behind a loopback projection. */
export class Loopback implements LoopbackInterface {
	readonly #server: Server
	readonly #port: number
	readonly #url: string
	#destruction: Promise<void> | undefined

	constructor(server: Server, port: number) {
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
