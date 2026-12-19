import type {
	EventSourceInterface,
	RecorderInterface,
	RecorderMap,
	RefusingFetchInterface,
	ResourceFactoryInterface,
	SignalInterface,
	SignalRegistration,
	TeardownInterface,
} from './types.js'
import { dropRegistration } from './helpers.js'
import { isRecorderMapComplete } from './validators.js'
import { Teardown } from './Teardown.js'

/**
 * Creates values that make common object readers throw or violate their assumptions.
 *
 * @returns A frozen array whose values are fresh on every call.
 * @remarks Every member makes a naive read throw or violates a naive structural assumption. A total
 * guard survives every member without throwing. Whether it accepts or refuses one is that guard's
 * own contract. Membership may grow in a release, so test the whole returned set in a loop and
 * include the index in each failure.
 *
 * - The self-referential record makes JSON record serialization throw.
 * - The revoked object proxy makes reflective object access throw.
 * - The property proxy makes a named property read throw.
 * - The key proxy makes key enumeration throw.
 * - The prototype proxy makes a prototype read throw.
 * - The null-prototype record makes a direct `hasOwnProperty` call throw.
 * - The array-target proxy passes an array check and makes an index read throw.
 * - The self-referential array makes JSON collection serialization throw.
 * - The sparse array violates the assumption that every index is enumerable.
 * - The hidden-key record violates the assumption that every own key is enumerable.
 * - The named getter makes its property read throw.
 * @example
 * ```ts
 * import { expect } from 'vitest'
 * import { createHostileValues } from '@orkestrel/test'
 *
 * function isWireRecord(value: unknown): value is Readonly<Record<string, string>> {
 * 	if (typeof value !== 'object' || value === null) return false
 * 	try {
 * 		if (Object.getPrototypeOf(value) !== Object.prototype) return false
 * 		Reflect.get(value, 'value')
 * 		if (Reflect.ownKeys(value).length === 0) return false
 * 		return Object.values(value).every((member) => typeof member === 'string')
 * 	} catch {
 * 		return false
 * 	}
 * }
 *
 * for (const [index, value] of createHostileValues().entries()) {
 * 	let accepted: boolean | undefined
 * 	expect(() => {
 * 		accepted = isWireRecord(value)
 * 	}, `hostile value ${index}`).not.toThrow()
 * 	expect(accepted, `hostile value ${index}`).toBe(false)
 * }
 * ```
 */
export function createHostileValues(): readonly unknown[] {
	const cyclic: Record<string, unknown> = {}
	cyclic.self = cyclic
	const revoked = Proxy.revocable({}, {})
	revoked.revoke()
	const cyclicArray: unknown[] = []
	cyclicArray.push(cyclicArray)
	const sparseArray = Array<unknown>(2)
	sparseArray[1] = 'present'
	const hidden = {}
	Object.defineProperty(hidden, 'hidden', { value: true })
	Reflect.set(hidden, 'self', hidden)
	const getter = {}
	Object.defineProperty(getter, 'danger', {
		enumerable: true,
		get() {
			throw new Error('Hostile named getter read')
		},
	})

	return Object.freeze([
		cyclic,
		revoked.proxy,
		new Proxy(
			{},
			{
				get() {
					throw new Error('Hostile property read')
				},
			},
		),
		new Proxy(
			{},
			{
				ownKeys() {
					throw new Error('Hostile key enumeration')
				},
			},
		),
		new Proxy(
			{},
			{
				getPrototypeOf() {
					throw new Error('Hostile prototype read')
				},
			},
		),
		Object.create(null),
		new Proxy([], {
			get() {
				throw new Error('Hostile array index read')
			},
		}),
		cyclicArray,
		sparseArray,
		hidden,
		getter,
	])
}

/**
 * Creates a recorder for callback arguments.
 *
 * @typeParam TArgs - The argument tuple to record.
 * @returns A recorder whose handler appends calls in order.
 */
export function createRecorder<
	TArgs extends readonly unknown[] = readonly unknown[],
>(): RecorderInterface<TArgs> {
	const calls: TArgs[] = []
	return {
		calls,
		get count() {
			return calls.length
		},
		handler(...args) {
			calls.push(args)
		},
		clear() {
			calls.length = 0
		},
	}
}

/**
 * Creates event recorders and subscribes them to the source.
 *
 * @typeParam TMap - The source's event names and delivered argument tuples.
 * @typeParam TName - The requested event names.
 * @param source - The source to subscribe to.
 * @param events - The events to record.
 * @returns A map from each requested event name to its recorder.
 * @throws Thrown when a listed event has no recorder, which a well-formed events array cannot
 * produce.
 * @remarks A duplicate event name installs a fresh recorder for every occurrence. The returned map
 * keeps the recorder installed for the last occurrence. `TName` derives from the array's element
 * type. An array declared with a wider union than its contents widens `TName` beyond the listed
 * events. The omitted key reads `undefined` at runtime under a non-optional type, and the guard
 * reports `true` because it checks the listed events. Pass a literal array or a tuple.
 */
export function createRecorders<
	TMap extends Record<string, readonly unknown[]>,
	TName extends keyof TMap,
>(source: EventSourceInterface<TMap>, events: readonly TName[]): RecorderMap<TMap, TName> {
	const recorders: { -readonly [K in TName]?: RecorderInterface<TMap[TName]> } = {}
	for (const event of events) {
		const recorder = createRecorder<TMap[TName]>()
		source.on(event, recorder.handler)
		recorders[event] = recorder
	}
	if (!isRecorderMapComplete<TMap, TName>(recorders, events)) {
		throw new Error('Emitter recorder map is incomplete')
	}
	return recorders
}

/**
 * Creates a real abort controller whose signal reports its live abort listeners.
 *
 * @returns The controller, its instrumented signal, and the current listener tally.
 * @remarks Instrumentation is installed on the created signal instance. A one-shot listener leaves
 * the tally when it fires, and removal accepts the original listener supplied by the caller. A
 * listener scoped by another signal leaves when that signal aborts. An already-aborted scope
 * installs and records nothing.
 */
export function createSignal(): SignalInterface {
	const controller = new AbortController()
	const signal = controller.signal
	const add = signal.addEventListener.bind(signal)
	const remove = signal.removeEventListener.bind(signal)
	const registrations: SignalRegistration[] = []

	Object.defineProperty(signal, 'addEventListener', {
		configurable: true,
		value(
			type: string,
			listener: EventListener | EventListenerObject | null,
			options?: boolean | AddEventListenerOptions,
		) {
			if (listener === null) return
			if (type !== 'abort') {
				add(type, listener, options)
				return
			}
			const capture = typeof options === 'boolean' ? options : (options?.capture ?? false)
			const scope = typeof options === 'object' ? options?.signal : undefined
			if (scope?.aborted === true) return
			if (
				registrations.some(
					(registration) => registration[0] === listener && registration[2] === capture,
				)
			) {
				return
			}
			const once = typeof options === 'object' && options?.once === true
			const cleanup = scope === undefined ? undefined : new AbortController()
			const installed: EventListenerObject = Object.freeze({
				handleEvent(this: EventListenerObject, event: Event) {
					if (once) dropRegistration(registrations, this)
					if (typeof listener === 'function') listener.call(signal, event)
					else listener.handleEvent(event)
				},
			})
			add(
				type,
				installed,
				typeof options === 'object'
					? options?.passive === undefined
						? { capture, once }
						: { capture, once, passive: options.passive }
					: options,
			)
			registrations.push([listener, installed, capture, cleanup])
			if (scope !== undefined && cleanup !== undefined) {
				scope.addEventListener(
					'abort',
					() => {
						const registration = dropRegistration(registrations, installed)
						if (registration === undefined) return
						remove(type, registration[1], { capture })
					},
					{ once: true, signal: cleanup.signal },
				)
			}
		},
	})
	Object.defineProperty(signal, 'removeEventListener', {
		configurable: true,
		value(
			type: string,
			listener: EventListener | EventListenerObject | null,
			options?: boolean | EventListenerOptions,
		) {
			if (listener === null) return
			if (type !== 'abort') {
				remove(type, listener, options)
				return
			}
			const capture = typeof options === 'boolean' ? options : (options?.capture ?? false)
			const index = registrations.findIndex(
				(registration) => registration[0] === listener && registration[2] === capture,
			)
			const registration = registrations[index]
			if (registration === undefined) {
				remove(type, listener, options)
				return
			}
			registrations.splice(index, 1)
			registration[3]?.abort()
			remove(type, registration[1], options)
		},
	})

	return {
		controller,
		signal,
		get count() {
			return registrations.length
		},
	}
}

/**
 * Creates a monotonically numbered resource factory with creation and destruction records.
 *
 * @returns A resource factory whose recorders retain every affected id in order.
 */
export function createResourceFactory(): ResourceFactoryInterface {
	const created = createRecorder<readonly [id: number]>()
	const destroyed = createRecorder<readonly [id: number]>()
	return {
		created,
		destroyed,
		create() {
			const id = created.calls.length + 1
			created.handler(id)
			return id
		},
		destroy(id) {
			destroyed.handler(id)
		},
	}
}

/**
 * Creates a fetch double that records the abort signal each request's init carries and rejects with `Error('fetch failed')`.
 *
 * @returns The double with its recorded signals and the fetch function to hand to the code under test.
 * @remarks Reaches no network and reads neither the target nor the abort state: a request carrying an
 * aborted signal still rejects with `fetch failed`, and a request whose init signal is absent or `null`
 * records nothing. A signal carried only by a `Request` input is not read.
 *
 * @example
 * ```ts
 * const refusing = createRefusingFetch()
 * await refusing.fetch('https://example.test/chat', { signal: AbortSignal.timeout(1000) }).catch(() => undefined)
 * refusing.signals.length // 1
 * ```
 */
export function createRefusingFetch(): RefusingFetchInterface {
	const recorded = createRecorder<readonly [signal: AbortSignal]>()
	return {
		get signals() {
			return recorded.calls.map(([signal]) => signal)
		},
		// `_input` conforms to fetch's parameter order; the target is unread.
		fetch(_input, init) {
			const signal = init?.signal
			if (signal !== null && signal !== undefined) recorded.handler(signal)
			return Promise.reject(new Error('fetch failed'))
		},
	}
}

/**
 * Creates a fetch function that answers every request with a fresh `200` NDJSON response of the chunks.
 *
 * @param chunks - The text chunks the body delivers, each UTF-8 encoded as one read, in order.
 * @returns A fetch function that streams the chunks and closes the body.
 * @remarks Ignores the request target and init, signal included.
 *
 * @example
 * ```ts
 * const fetcher = createStreamingFetch(['{"done":false}\n', '{"done":true}\n'])
 * const response = await fetcher('https://example.test/chat')
 * await response.text() // '{"done":false}\n{"done":true}\n'
 * ```
 */
export function createStreamingFetch(chunks: readonly string[]): typeof globalThis.fetch {
	return () =>
		Promise.resolve(
			new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						const encoder = new TextEncoder()
						for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
						controller.close()
					},
				}),
				{ headers: { 'Content-Type': 'application/x-ndjson' } },
			),
		)
}

/**
 * Creates a teardown list that runs registered handlers newest-first.
 *
 * @returns A teardown list that awaits every handler and collects failures.
 */
export function createTeardown(): TeardownInterface {
	const teardown = new Teardown()
	return {
		get count() {
			return teardown.count
		},
		add: teardown.add.bind(teardown),
		destroy: teardown.destroy.bind(teardown),
	}
}
