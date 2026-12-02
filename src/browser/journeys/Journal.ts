import type { JournalInterface, JournalStep } from './types.js'
import { recordConsole } from './helpers.js'

/** Owns the state and console subscriptions behind a journal projection. */
export class Journal implements JournalInterface {
	readonly #steps: JournalStep[] = []
	readonly #output: string[] = []
	#state:
		| { readonly phase: 'idle' }
		| {
				readonly phase: 'active'
				readonly intercepted: Pick<Console, 'debug' | 'error' | 'info' | 'log' | 'warn'>
				readonly listeners: AbortController
		  } = { phase: 'idle' }
	get steps(): readonly JournalStep[] {
		return [...this.#steps]
	}
	get output(): readonly string[] {
		return [...this.#output]
	}
	start() {
		this.#steps.length = 0
		this.#output.length = 0
		if (this.#state.phase === 'active') return
		const intercepted = {
			debug: console.debug,
			error: console.error,
			info: console.info,
			log: console.log,
			warn: console.warn,
		}
		for (const channel of ['debug', 'error', 'info', 'log', 'warn'] as const) {
			console[channel] = recordConsole(channel, this.#output, intercepted[channel])
		}
		const listeners = new AbortController()
		this.#state = { phase: 'active', intercepted, listeners }
		window.addEventListener(
			'error',
			(event) => {
				this.#output.push(`error: ${event.message}`)
			},
			{ signal: listeners.signal },
		)
		window.addEventListener(
			'unhandledrejection',
			(event) => {
				this.#output.push(`rejection: ${String(event.reason)}`)
			},
			{ signal: listeners.signal },
		)
	}
	stop() {
		if (this.#state.phase !== 'active') return
		const { intercepted, listeners } = this.#state
		this.#state = { phase: 'idle' }
		Object.assign(console, intercepted)
		listeners.abort()
	}
	record(action: string, trigger: string, result: string) {
		if (this.#state.phase !== 'active') return
		this.#steps.push(Object.freeze({ action, trigger, result }))
	}
}
