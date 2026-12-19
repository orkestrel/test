import type { TeardownHandler, TeardownInterface } from './types.js'

/**
 * Owns the handlers behind a teardown projection.
 *
 * @example
 * ```ts
 * import { Teardown } from '@orkestrel/test'
 *
 * const teardown = new Teardown()
 * teardown.add(() => {})
 * teardown.count // 1
 * await teardown.destroy()
 * teardown.count // 0
 * ```
 */
export class Teardown implements TeardownInterface {
	#handlers: TeardownHandler[] = []
	#tail: Promise<void> = Promise.resolve()

	get count(): number {
		return this.#handlers.length
	}

	add(handler: TeardownHandler): void {
		this.#handlers.push(handler)
	}

	async destroy(): Promise<void> {
		const previous = this.#tail
		const gate = Promise.withResolvers<void>()
		this.#tail = gate.promise
		await previous
		try {
			const snapshot = this.#handlers
			this.#handlers = []
			const failures: unknown[] = []
			for (const handler of snapshot.reverse()) {
				try {
					await handler()
				} catch (error) {
					failures.push(error)
				}
			}
			if (failures.length === 1) throw failures[0]
			if (failures.length > 1) throw new AggregateError(failures)
		} finally {
			gate.resolve()
		}
	}
}
