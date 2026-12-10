import type { JournalInterface, JournalOptions, JournalSink, JournalStep } from './types.js'
import {
	defaultOption,
	isBoolean,
	isFunction,
	optionalOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { emitJournalTrace, recordConsole } from './helpers.js'

/**
 * Owns the state and console subscriptions behind a journal projection.
 *
 * @example
 * ```ts
 * import { Journal } from '@orkestrel/test/browser'
 *
 * const journal = new Journal({ trace: false })
 * journal.start()
 * journal.record('click', 'Evaluate', 'alerts=0')
 * journal.stop()
 * journal.steps.length // 1
 * ```
 */
export class Journal implements JournalInterface {
	readonly #steps: JournalStep[] = []
	readonly #output: string[] = []
	readonly #sink: JournalSink | undefined
	readonly #trace: boolean
	#origin = 0
	#previous = 0
	#phase: string | undefined = undefined
	#state:
		| { readonly phase: 'idle' }
		| {
				readonly phase: 'active'
				readonly intercepted: Pick<Console, 'debug' | 'error' | 'info' | 'log' | 'warn'>
				readonly listeners: AbortController
		  } = { phase: 'idle' }

	constructor(options?: JournalOptions) {
		const resolved = resolveOptionFields(options, {
			sink: optionalOption((value): value is JournalSink => isFunction(value), {
				limit: 'a function',
			}),
			trace: defaultOption(isBoolean, true),
		})
		this.#sink = resolved.sink
		this.#trace = resolved.trace
	}

	get steps(): readonly JournalStep[] {
		return [...this.#steps]
	}

	get output(): readonly string[] {
		return [...this.#output]
	}

	start() {
		this.#steps.length = 0
		this.#output.length = 0
		this.#phase = undefined
		this.#origin = performance.now()
		this.#previous = 0
		if (this.#state.phase !== 'active') {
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
		if (this.#trace) emitJournalTrace({ category: 'journey', label: 'start', time: 0 }, this.#sink)
	}

	stop() {
		if (this.#state.phase !== 'active') return
		const { intercepted, listeners } = this.#state
		this.#state = { phase: 'idle' }
		Object.assign(console, intercepted)
		listeners.abort()
		const phase = this.#phase
		this.#phase = undefined
		if (this.#trace) {
			emitJournalTrace(
				{
					category: 'journey',
					label: 'stop',
					...(phase === undefined ? {} : { phase }),
					time: Math.round(performance.now() - this.#origin),
				},
				this.#sink,
			)
		}
	}

	phase(name: string) {
		if (this.#state.phase !== 'active') return
		this.#phase = name
		if (this.#trace) {
			emitJournalTrace(
				{
					category: 'journey',
					label: 'phase',
					phase: name,
					time: Math.round(performance.now() - this.#origin),
				},
				this.#sink,
			)
		}
	}

	record(action: string, trigger: string, result: string) {
		if (this.#state.phase !== 'active') return
		const time = Math.round(performance.now() - this.#origin)
		const duration = Math.max(0, time - this.#previous)
		this.#previous = time
		const phase = this.#phase
		this.#steps.push(
			Object.freeze(
				phase === undefined
					? { action, trigger, result, time }
					: { action, trigger, result, time, phase },
			),
		)
		if (this.#trace) {
			emitJournalTrace(
				{
					category: 'journey',
					label: action,
					...(phase === undefined ? {} : { phase }),
					step: `${action} ${trigger}`,
					detail: result,
					time,
					duration,
				},
				this.#sink,
			)
		}
	}
}
