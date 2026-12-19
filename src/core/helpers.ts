import type { Result } from '@orkestrel/contract'
import type {
	ChunkParserInterface,
	EventSubscriber,
	HeadersSource,
	JSONSafe,
	RetryObservation,
	RetryOptions,
	SignalRegistration,
	StateScenario,
	TextCollectionOptions,
	TextWaitOptions,
	WaitOptions,
} from './types.js'
import {
	attempt,
	isArray,
	isDefined,
	isError,
	isFiniteNumber,
	isFunction,
	isInteger,
	isNumber,
	isObject,
	isRecord,
	isString,
	isSymbol,
	settle,
} from '@orkestrel/contract'

/**
 * Checks the resolved bounds one bounded wait runs under.
 *
 * @param subject - The bound's owner, which opens each refusal message.
 * @param budget - The resolved elapsed-time limit in milliseconds.
 * @param interval - The resolved delay between readings in milliseconds.
 * @throws An `Error` reading `<subject> budget must be finite and non-negative` or
 * `<subject> interval must be finite and non-negative`.
 * @remarks Every member of the wait family resolves its own defaults first and passes the resolved
 * numbers here, so each keeps its own defaults while one contract states what a bound must be.
 *
 * @example
 * ```ts
 * import { checkBounds } from '@orkestrel/test'
 *
 * checkBounds('Wait', 1000, 10) // undefined
 *
 * // Throws Error: Retry budget must be finite and non-negative
 * checkBounds('Retry', -1, 10)
 * ```
 */
export function checkBounds(subject: string, budget: number, interval: number): void {
	if (!isFiniteNumber(budget) || budget < 0) {
		throw new Error(`${subject} budget must be finite and non-negative`)
	}
	if (!isFiniteNumber(interval) || interval < 0) {
		throw new Error(`${subject} interval must be finite and non-negative`)
	}
}

/**
 * Builds the error {@link retryUntil} raises when its elapsed-time budget runs out.
 *
 * @param description - The operation the retry was named for.
 * @param budget - The elapsed-time limit in milliseconds.
 * @param elapsed - The milliseconds the retry actually spent.
 * @param last - The rendered last unsatisfying value, or `undefined` when the retry produced none.
 * @param cause - The last producer error, which becomes the returned error's `cause`.
 * @returns The exhaustion error, unthrown.
 * @remarks Both of `retryUntil`'s elapsed checks raise this one message, so an edit to it lands in
 * one place. The rendered value is appended only when the retry produced one.
 *
 * @example
 * ```ts
 * import { buildRetryExhausted } from '@orkestrel/test'
 *
 * const exhausted = buildRetryExhausted('registry answers', 30, 31, '"starting"', undefined)
 *
 * exhausted.message
 * // 'Retry "registry answers" did not succeed within 30ms (waited 31ms) (last value: "starting")'
 * ```
 */
export function buildRetryExhausted(
	description: string,
	budget: number,
	elapsed: number,
	last: string | undefined,
	cause: unknown,
): Error {
	return new Error(
		`Retry "${description}" did not succeed within ${budget}ms (waited ${elapsed}ms)${last === undefined ? '' : ` (last value: ${last})`}`,
		{ cause },
	)
}

/**
 * Builds the error a refused fixture build raises, named for the row it was building for.
 *
 * @param name - The row's name, which opens the message.
 * @param cause - The value the builder refused with, which becomes the returned error's `cause`.
 * @returns The refusal, unthrown.
 * @remarks {@link executeScenarios} raises this one, and `createHarness` in the browser environment
 * announces its `message` on the row it refused, so the runner and the harness name a refused build
 * with one sentence rather than two spellings of it. The refusal arrives as the `cause` by identity,
 * so its own message and stack survive the naming.
 *
 * @example
 * ```ts
 * import { buildRefusal } from '@orkestrel/test'
 *
 * buildRefusal('closed opens through the summary', new Error('no fixture')).message
 * // 'closed opens through the summary: build refused'
 * ```
 */
export function buildRefusal(name: string, cause: unknown): Error {
	return new Error(`${name}: build refused`, { cause })
}

/**
 * Drops the registration an instrumented signal installed for one listener.
 *
 * @param registrations - The live registration list, spliced in place.
 * @param installed - The installed listener naming the registration to drop.
 * @returns The dropped registration, or `undefined` when the list holds none for that listener.
 * @remarks The dropped registration's cleanup controller is aborted as it leaves, so the scope
 * subscription installed beside it leaves with it. Removing the installed listener from the signal
 * stays with the caller, because only the scope-abort path has one to remove.
 *
 * @example
 * ```ts
 * import type { SignalRegistration } from '@orkestrel/test'
 * import { dropRegistration } from '@orkestrel/test'
 *
 * const listener: EventListener = () => undefined
 * const installed: EventListenerObject = { handleEvent: () => undefined }
 * const cleanup = new AbortController()
 * const registrations: SignalRegistration[] = [[listener, installed, true, cleanup]]
 *
 * dropRegistration(registrations, installed)?.[1] === installed // true
 * cleanup.signal.aborted // true
 * dropRegistration(registrations, installed) // undefined
 * ```
 */
export function dropRegistration(
	registrations: SignalRegistration[],
	installed: EventListener | EventListenerObject,
): SignalRegistration | undefined {
	const index = registrations.findIndex((registration) => registration[1] === installed)
	const registration = registrations[index]
	if (registration === undefined) return undefined
	registrations.splice(index, 1)
	registration[3]?.abort()
	return registration
}

/**
 * Waits for a host timer to elapse.
 *
 * @param ms - The delay in milliseconds. Default: `0`.
 * @returns A promise that resolves after the timer fires.
 */
export function waitForDelay(ms = 0): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Waits until an abort signal is aborted.
 *
 * @param signal - The signal to observe.
 * @returns A promise that resolves when the signal is aborted.
 * @remarks An already-aborted signal resolves immediately. Otherwise the wait parks on a one-shot
 * abort listener without a timer or polling.
 */
export function waitForAbort(signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.resolve()
	return new Promise((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
}

/**
 * Waits until a condition holds within an elapsed-time budget.
 *
 * @param description - The condition described in a timeout error.
 * @param condition - The synchronous or asynchronous condition to read.
 * @param options - The time bounds and abort signal.
 * @returns A promise that resolves when the condition first returns `true`.
 * @throws The condition's thrown value, the abort reason, or an `Error` when a bound is invalid or
 * the condition does not hold within the budget.
 * @remarks The first read is immediate. Default budget: `1000` milliseconds. Default interval: `10`
 * milliseconds.
 */
export async function waitForCondition(
	description: string,
	condition: () => boolean | Promise<boolean>,
	options?: WaitOptions,
): Promise<void> {
	const budget = options?.budget ?? 1000
	const interval = options?.interval ?? 10
	checkBounds('Wait', budget, interval)

	const start = performance.now()
	while (true) {
		options?.signal?.throwIfAborted()
		const held = await condition()
		options?.signal?.throwIfAborted()
		if (held) return

		const elapsed = performance.now() - start
		if (elapsed >= budget) {
			throw new Error(
				`Condition "${description}" did not hold within ${budget}ms (waited ${elapsed}ms)`,
			)
		}
		const signal = options?.signal
		if (signal === undefined) {
			await waitForDelay(interval)
		} else {
			signal.throwIfAborted()
			const cleanup = new AbortController()
			const timer = Promise.withResolvers<void>()
			const handle = setTimeout(timer.resolve, interval)
			const aborted = new Promise<never>((_resolve, reject) => {
				signal.addEventListener('abort', () => reject(signal.reason), {
					once: true,
					signal: cleanup.signal,
				})
			})
			try {
				await Promise.race([timer.promise, aborted])
			} finally {
				clearTimeout(handle)
				cleanup.abort()
			}
		}
	}
}

/**
 * Waits until a reading of text carries an expected sentence.
 *
 * @param description - The wait described in a timeout error.
 * @param read - The synchronous reading to take, such as the text of one named region.
 * @param text - The sentence the reading must carry.
 * @param options - The time bounds, the abort signal, the exactness switch, and the departure.
 * @returns The first reading that satisfies the expectation.
 * @throws The reader's thrown value, the abort reason, or an `Error` when `text` or `absent` is
 * empty, `text` carries `absent`, a bound is invalid, or the expectation is not met within the
 * budget.
 * @remarks
 * The reading is a parameter rather than a target this resolves, so the same wait serves a whole
 * page, one named region, and a value a host-independent test computes. Scope it as narrowly as the
 * claim: a wait over the whole page resolves on the sentence wherever it lands.
 *
 * {@link waitForCondition} owns the poll, so the bounds, the timeout voice, and the abort reason are
 * that helper's, and a reader that throws stops the wait rather than counting as a reading that did
 * not satisfy it. Default budget: `1000` milliseconds. Default interval: `10` milliseconds.
 *
 * An empty expectation is refused rather than satisfied by the first reading, because every string
 * contains the empty string and every reading equals it only when the screen is blank.
 *
 * A departure the expectation itself carries is refused the same way, before any reading. A reading
 * that satisfies the arrival carries the departure too — under `exact` it equals `text` and without
 * it contains `text` — so no reading can ever satisfy the poll and the wait would spend its whole
 * budget on a contradiction in the call.
 *
 * @example
 * ```ts
 * import { waitForText } from '@orkestrel/test'
 *
 * await waitForText('the ledger arrives', () => panel.innerText, 'Two entries')
 *
 * // Throws Error: Text expectation must not be empty
 * await waitForText('anything', () => panel.innerText, '')
 *
 * // Throws Error: Text departure must not appear in the text expectation
 * await waitForText('anything', () => panel.innerText, 'Two entries', { absent: 'entries' })
 * ```
 */
export async function waitForText(
	description: string,
	read: () => string,
	text: string,
	options?: TextWaitOptions,
): Promise<string> {
	if (text.length === 0) throw new Error('Text expectation must not be empty')
	const absent = options?.absent
	if (absent !== undefined && absent.length === 0) {
		throw new Error('Text expectation must not be empty')
	}
	if (absent !== undefined && text.includes(absent)) {
		throw new Error('Text departure must not appear in the text expectation')
	}
	const exact = options?.exact ?? false
	const accepted = Promise.withResolvers<string>()
	await waitForCondition(
		description,
		() => {
			const observed = read()
			const carries = exact ? observed === text : observed.includes(text)
			const held = carries && (absent === undefined || !observed.includes(absent))
			if (held) accepted.resolve(observed)
			return held
		},
		options,
	)
	return accepted.promise
}

/**
 * Repeats a producer until one produced value satisfies a predicate.
 *
 * @typeParam T - The produced value type.
 * @param description - The operation described in an exhaustion error.
 * @param produce - The synchronous or asynchronous operation to repeat.
 * @param satisfied - The predicate that accepts a produced value.
 * @param options - The time, attempt, and abort bounds.
 * @returns The first produced value the predicate accepts.
 * @throws The predicate's thrown value, the abort reason, or an `Error` when a bound is invalid or
 * the retry exhausts its budget or attempts.
 * @remarks A producer throw counts as an unsatisfied attempt. The last producer error becomes the
 * exhaustion error's `cause`. Default budget: `1000` milliseconds. Default interval: `10`
 * milliseconds.
 */
export async function retryUntil<T>(
	description: string,
	produce: () => T | Promise<T>,
	satisfied: (value: T) => boolean,
	options?: RetryOptions,
): Promise<T> {
	const budget = options?.budget ?? 1000
	const interval = options?.interval ?? 10
	const attempts = options?.attempts
	checkBounds('Retry', budget, interval)
	if (isDefined(attempts) && (!isInteger(attempts) || attempts < 1)) {
		throw new Error('Retry attempts must be a positive integer')
	}

	const start = performance.now()
	const outcomes: Array<Result<string, unknown>> = []
	while (true) {
		options?.signal?.throwIfAborted()
		const previous = outcomes.reduce<RetryObservation>(
			(summary, outcome) =>
				outcome.success
					? { ...summary, last: outcome.value }
					: { ...summary, cause: outcome.error },
			{ last: undefined, cause: undefined },
		)
		if (outcomes.length > 0) {
			const elapsed = performance.now() - start
			if (elapsed >= budget) {
				throw buildRetryExhausted(description, budget, elapsed, previous.last, previous.cause)
			}
		}
		// A synchronous throw is captured before any await, so it exhausts the attempt ahead of an abort
		// queued as a microtask; only the produced value or promise is awaited.
		const attempted = attempt(produce)
		const produced: Readonly<PromiseSettledResult<T>> = attempted.success
			? await captureProduction(() => attempted.value)
			: { status: 'rejected', reason: attempted.error }
		options?.signal?.throwIfAborted()

		if (produced.status === 'fulfilled') {
			if (satisfied(produced.value)) return produced.value
			const rendered = renderRetryValue(produced.value)
			outcomes.push({
				success: true,
				value: rendered.length > 200 ? `${rendered.slice(0, 197)}...` : rendered,
			})
		} else {
			outcomes.push({ success: false, error: produced.reason })
		}
		const latest = outcomes.at(-1)
		const last = latest?.success === true ? latest.value : previous.last
		const cause = latest?.success === false ? latest.error : previous.cause

		const elapsed = performance.now() - start
		if (elapsed >= budget) {
			throw buildRetryExhausted(description, budget, elapsed, last, cause)
		}
		if (attempts !== undefined && outcomes.length >= attempts) {
			throw new Error(
				`Retry "${description}" did not succeed within ${attempts} attempts${last === undefined ? '' : ` (last value: ${last})`}`,
				{ cause },
			)
		}
		const delay = Math.min(interval, budget - elapsed)
		const signal = options?.signal
		if (signal === undefined) {
			await waitForDelay(delay)
		} else {
			signal.throwIfAborted()
			const cleanup = new AbortController()
			const timer = Promise.withResolvers<void>()
			const handle = setTimeout(timer.resolve, delay)
			const aborted = new Promise<never>((_resolve, reject) => {
				signal.addEventListener('abort', () => reject(signal.reason), {
					once: true,
					signal: cleanup.signal,
				})
			})
			try {
				await Promise.race([timer.promise, aborted])
			} finally {
				clearTimeout(handle)
				cleanup.abort()
			}
		}
	}
}

/**
 * Invokes an unknown method through an explicit unchecked result contract.
 *
 * @typeParam T - The result type claimed by the caller.
 * @param target - The value used as the method's `this` argument.
 * @param method - The unknown method to invoke.
 * @param args - The arguments to pass.
 * @returns The method's result under the caller's claimed type.
 * @throws A `TypeError` when `method` is not callable.
 * @remarks The caller owns the claim that the returned value has type `T`. The contained `any`
 * bridges the unchecked runtime result to that caller-owned claim.
 */
export function invokeUnchecked<T>(target: unknown, method: unknown, args: readonly unknown[]): T {
	if (typeof method !== 'function') throw new TypeError('Method must be callable')
	const result: T = Reflect.apply(method, target, args)
	return result
}

/**
 * Reads a property from an unknown object or function.
 *
 * @typeParam T - The property type claimed by the caller.
 * @param target - The unknown value to read.
 * @param key - The property key to read.
 * @returns The property value under the caller's claimed type.
 * @throws A `TypeError` when `target` is neither an object nor a function.
 * @remarks The caller owns the claim that the returned value has type `T`. The contained `any`
 * bridges the unchecked runtime result to that caller-owned claim.
 */
export function readProperty<T>(target: unknown, key: PropertyKey): T {
	if ((typeof target !== 'object' || target === null) && typeof target !== 'function') {
		throw new TypeError('Target must be an object or function')
	}
	const result: T = Reflect.get(target, key)
	return result
}

/**
 * Normalizes headers into a frozen plain record.
 *
 * @param init - The platform header initializer to normalize.
 * @returns A frozen record of normalized header names and values.
 * @remarks Normalization follows the host `Headers` implementation, including lowercased names and
 * combined values.
 */
export function flattenHeaders(init: HeadersSource): Readonly<Record<string, string>> {
	return Object.freeze(Object.fromEntries(new Headers(init).entries()))
}

/**
 * Waits for the first delivery from an event subscription.
 *
 * @typeParam TArgs - The delivered argument tuple.
 * @param subscribe - The function that installs the event listener and may return its cleanup.
 * @param description - The event described in a timeout error.
 * @param options - The time bounds and abort signal.
 * @returns The first delivered argument tuple.
 * @throws The subscription's thrown value, the abort reason, or an `Error` when a bound is invalid
 * or the event is not delivered within the budget.
 * @remarks Default budget: `1000` milliseconds. The interval is validated for consistency with the
 * wait family but is not used because this helper parks on the event.
 */
export async function waitForEvent<TArgs extends readonly unknown[]>(
	subscribe: EventSubscriber<TArgs>,
	description: string,
	options?: WaitOptions,
): Promise<TArgs> {
	const budget = options?.budget ?? 1000
	const interval = options?.interval ?? 10
	checkBounds('Event', budget, interval)

	const signal = options?.signal
	signal?.throwIfAborted()
	const delivery = Promise.withResolvers<TArgs>()
	const controller = new AbortController()
	const expiry = Promise.withResolvers<TArgs>()
	const timeout = setTimeout(() => {
		expiry.reject(new Error(`Event "${description}" was not delivered within ${budget}ms`))
	}, budget)
	const pending: Array<Promise<TArgs>> = [delivery.promise, expiry.promise]
	if (signal !== undefined) {
		pending.push(
			new Promise((_resolve, reject) => {
				const combined = AbortSignal.any([signal, controller.signal])
				combined.addEventListener(
					'abort',
					() => {
						if (signal.aborted) reject(signal.reason)
					},
					{ once: true },
				)
			}),
		)
	}
	const result = Promise.race(pending)
	const subscription = attempt(() => subscribe((...args) => delivery.resolve(args)))
	try {
		if (!subscription.success) delivery.reject(subscription.error)
		return await result
	} finally {
		controller.abort()
		clearTimeout(timeout)
		if (subscription.success) subscription.value?.()
	}
}

/**
 * Decodes newline-delimited JSON values.
 *
 * @param text - The JSON Lines text to decode.
 * @returns The decoded values in physical-line order.
 * @throws An `Error` naming the malformed physical line, with the native `SyntaxError` as its
 * `cause`.
 * @remarks An empty line contributes no value, and a trailing carriage return is dropped before the
 * line is parsed, so text written with either line ending decodes the same.
 *
 * @example
 * ```ts
 * import { decodeJSONLines } from '@orkestrel/test'
 *
 * decodeJSONLines('{"ready":true}\n7\n') // [{ ready: true }, 7]
 *
 * // Throws Error: Invalid JSON on line 3
 * decodeJSONLines('{}\n\n{')
 * ```
 */
export function decodeJSONLines(text: string): readonly unknown[] {
	const values: unknown[] = []
	for (const [index, physical] of text.split('\n').entries()) {
		const line = physical.endsWith('\r') ? physical.slice(0, -1) : physical
		if (line.length === 0) continue
		try {
			const value: unknown = JSON.parse(line)
			values.push(value)
		} catch (cause) {
			throw new Error(`Invalid JSON on line ${index + 1}`, { cause })
		}
	}
	return values
}

/**
 * Collects every string a value holds, reading arrays and records and nothing else.
 *
 * @param value - The value to read, such as a result record, a definition, or a subject.
 * @param options - Selects whether record keys count and which keys to leave out.
 * @returns The strings in depth-first order: array entries in index order, and for each record
 * entry its key (when `keyed`) before the texts beneath its value.
 * @remarks `keyed` counts each record key as a text ahead of its value's texts. Each array and
 * record is read once per call, so a cycle ends the walk and a shared
 * reference contributes its texts at its first position only. A key named in `exclude` drops its
 * entry and everything beneath it, whatever record holds it. Numbers, booleans, `null`, functions,
 * and class instances other than arrays contribute nothing.
 *
 * @example
 * ```ts
 * import { collectTexts } from '@orkestrel/test'
 *
 * const result = { message: 'ready', trace: ['step one'], parts: [{ label: 'a' }] }
 * collectTexts(result) // ['ready', 'step one', 'a']
 * collectTexts(result, { keyed: true }) // ['message', 'ready', 'trace', 'step one', 'parts', 'label', 'a']
 * collectTexts(result, { exclude: ['trace'] }) // ['ready', 'a']
 * ```
 */
export function collectTexts(
	value: unknown,
	options: TextCollectionOptions = {},
): readonly string[] {
	const { keyed = false, exclude = [] } = options
	const pending: unknown[] = [value]
	const seen = new Set<unknown>()
	const texts: string[] = []
	while (pending.length > 0) {
		const current = pending.pop()
		if (isString(current)) {
			texts.push(current)
		} else if (isArray<unknown>(current) && !seen.has(current)) {
			seen.add(current)
			for (const child of current.toReversed()) pending.push(child)
		} else if (isRecord(current) && !seen.has(current)) {
			seen.add(current)
			const entries = Object.entries(current)
				.filter(([key]) => !exclude.includes(key))
				.toReversed()
			for (const [key, child] of entries) {
				pending.push(child)
				if (keyed) pending.push(key)
			}
		}
	}
	return texts
}

/**
 * Collects the class names one selector text names, decoded and without repeats.
 *
 * @param selector - A selector list as `CSSStyleRule.selectorText` serializes it, functional
 * pseudo-classes and CSS escapes included.
 * @returns The decoded class names, each once, sorted by code unit.
 * @throws Thrown when a quote, comment, attribute block, or parenthesis is left open or closed
 * twice, when an escape is cut short, when a class name opens with a digit, or when the text
 * carries a character outside the selector alphabet, such as a declaration block's braces. The
 * error reads `Unreadable selector: <selector>`.
 *
 * @remarks
 * This reads tokens, not the selector grammar: it never decides whether a selector is valid, only
 * which class names it carries. Text inside a quoted string, a comment, or an attribute block
 * contributes no name, so `[title=".card"]` names no class, and an escaped name decodes to the
 * class it means, so `.sm\:flex` names `sm:flex`. A name may open with an underscore, a hyphen, two
 * hyphens, a non-ASCII letter, or an escape, which is what the CSS identifier rule admits.
 *
 * An escape naming code point zero, a surrogate, or a point past the Unicode range decodes to the
 * replacement character, as the CSS syntax rule decodes it.
 *
 * @example
 * ```ts
 * import { collectSelectorClasses } from '@orkestrel/test'
 *
 * collectSelectorClasses('.panel.active:not(.hidden)') // ['active', 'hidden', 'panel']
 * collectSelectorClasses(String.raw`.sm\:flex[title=".card"]`) // ['sm:flex']
 *
 * // Throws Error: Unreadable selector: .card { color: red }
 * collectSelectorClasses('.card { color: red }')
 * ```
 */
export function collectSelectorClasses(selector: string): readonly string[] {
	const escape = String.raw`\\(?:[0-9a-f]{1,6}(?:\r\n|[ \t\r\n\f])?|[^\r\n\f0-9a-f])`
	const name = String.raw`(?:${escape}|[-\w\u{80}-\u{10FFFF}])`
	const prefix = String.raw`(?:--|-?(?:[_a-z\u{80}-\u{10FFFF}]|${escape}))`
	const quoted = String.raw`"(?:[^"\\\r\n\f]|\\(?:\r\n|[\s\S]))*"|'(?:[^'\\\r\n\f]|\\(?:\r\n|[\s\S]))*'`
	const comment = String.raw`/\*[\s\S]*?\*/`
	const attribute = String.raw`\[(?:${quoted}|${comment}|${escape}|/(?!\*)|[^[\]"'\\/])*\]`
	// Each match starts where the last one ended, so the matches cover the whole text exactly when
	// every character belongs to a token; a gap is a character no token reads.
	const tokens = [
		...selector.matchAll(
			new RegExp(
				String.raw`${quoted}|${comment}|${attribute}|\.(${prefix}${name}*)|${name}+|[()]|[\s>+~,*:#|&=]`,
				'giuy',
			),
		),
	]
	const covered = tokens.reduce((length, [text]) => length + text.length, 0)
	const depth = tokens.reduce(
		(open, [text]) => (open < 0 ? open : open + Number(text === '(') - Number(text === ')')),
		0,
	)
	if (covered !== selector.length || depth !== 0) {
		throw new Error(`Unreadable selector: ${selector}`)
	}
	const names = tokens.flatMap(([, token]) =>
		token === undefined
			? []
			: [
					token.replace(
						/\\([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|\\([^\r\n\f])/giu,
						(_escape: string, hex: string | undefined, escaped: string | undefined) => {
							if (hex === undefined) return requireValue(escaped)
							const point = Number.parseInt(hex, 16)
							return String.fromCodePoint(
								point === 0 || point > 0x10_ff_ff || (point >= 0xd8_00 && point <= 0xdf_ff)
									? 0xff_fd
									: point,
							)
						},
					),
				],
	)
	return Object.freeze([...new Set(names)].sort())
}

/**
 * Captures the value thrown by a thunk.
 *
 * @param thunk - The work whose thrown value to capture.
 * @returns The thrown value, or `undefined` when the thunk completes.
 */
export function captureError(thunk: () => unknown): unknown {
	const outcome = attempt(thunk)
	return outcome.success ? undefined : outcome.error
}

/**
 * Narrows a value away from `null` and `undefined`, throwing when it is absent.
 *
 * @typeParam T - The required value type.
 * @param value - The value to check.
 * @param message - The error message used when the value is absent. Default: `'Value is required'`.
 * @returns The present value.
 * @throws An `Error` carrying `message` when the value is `null` or `undefined`.
 */
export function requireValue<T>(value: T | null | undefined, message = 'Value is required'): T {
	if (!isDefined(value)) throw new Error(message)
	return value
}

/**
 * Collects every value from an async iterable.
 *
 * @typeParam T - The yielded value type.
 * @param source - The async iterable to drain.
 * @returns The yielded values in iteration order.
 */
export async function collect<T>(source: AsyncIterable<T>): Promise<readonly T[]> {
	const values: T[] = []
	for await (const value of source) values.push(value)
	return values
}

/**
 * Collects every value from a readable stream.
 *
 * @typeParam T - The streamed value type.
 * @param stream - The readable stream to drain.
 * @returns The streamed values in read order.
 */
export async function collectStream<T>(stream: ReadableStream<T>): Promise<readonly T[]> {
	const reader = stream.getReader()
	const values: T[] = []
	try {
		while (true) {
			const result = await reader.read()
			if (result.done) return values
			values.push(result.value)
		}
	} finally {
		reader.releaseLock()
	}
}

/**
 * Copies a JSON value through serialization and parsing.
 *
 * @typeParam T - The copied value's type, which the copy keeps.
 * @param value - The value to copy, bounded by its own `JSONSafe` projection.
 * @returns The parsed JSON copy.
 * @remarks Non-finite numbers throw because JSON would replace them with `null`. Negative zero is
 * normalized to zero by JSON serialization. The bound intersects `JSONSafe<T>` rather than
 * constraining `T` to `JSONValue`, so an interface-typed value round-trips.
 */
export function roundTripJSON<T>(value: T & JSONSafe<T>): T {
	const serialized = JSON.stringify(value, (_key, current) => {
		if (current === undefined || isFunction(current) || isSymbol(current)) {
			throw new Error('JSON values must not contain undefined, functions, or symbols')
		}
		if (isNumber(current) && !isFiniteNumber(current)) {
			throw new Error('JSON values must contain finite numbers')
		}
		return current
	})
	const parsed: T = JSON.parse(serialized)
	const pending: unknown[] = [parsed]
	while (pending.length > 0) {
		const current = pending.pop()
		if (isNumber(current) && !isFiniteNumber(current)) {
			throw new Error('JSON values must contain finite numbers')
		}
		if (isArray(current)) {
			for (const child of current) pending.push(child)
		} else if (isObject(current)) {
			for (const child of Object.values(current)) pending.push(child)
		}
	}
	return parsed
}

/**
 * Resolves the parent directory of a calling module, which is the workspace root when called from
 * the conventional `tests/setup.ts` location.
 *
 * @param meta - The calling module metadata.
 * @returns The root URL one directory above the calling file.
 */
export function resolveRoot(meta: ImportMeta): URL {
	return new URL('../', meta.url)
}

/**
 * Drives one statechart scenario through its arrange, act, and assert phases.
 *
 * @typeParam TState - The states the entity moves between.
 * @typeParam TEvent - The events the entity accepts.
 * @typeParam TContext - The fixture the phases drive.
 * @param scenario - The scenario to drive.
 * @param context - The fixture handed to each phase.
 * @returns A promise that resolves after the assert phase completes.
 * @throws An `Error` whose message opens with the transition's `name` and whose `cause` is the value
 * the failing phase threw.
 * @remarks Each phase is awaited before the next begins, so an asynchronous arrange settles before
 * the event is applied. The phases receive the transition's own parts: `arrange` receives `from`,
 * `act` receives `event`, and `assert` receives `to`.
 *
 * The row's name is prepended because a table's rows run under one test name, so a bare assertion
 * message says what failed and never which row. A thrown `Error` keeps its own message after the
 * name and arrives as the `cause`; anything else thrown is named by its type and arrives as the
 * `cause` unchanged.
 *
 * @example
 * ```ts
 * await executeScenario(scenarios[0], { disclosure: new Disclosure() })
 * ```
 */
export async function executeScenario<TState extends string, TEvent extends string, TContext>(
	scenario: StateScenario<TState, TEvent, TContext>,
	context: TContext,
): Promise<void> {
	const transition = scenario.transition
	const outcome = await settle(async () => {
		await scenario.arrange(context, transition.from)
		await scenario.act(context, transition.event)
		await scenario.assert(context, transition.to)
	})
	if (!outcome.success) {
		const cause = outcome.error
		const message = isError(cause) ? cause.message : `threw a non-error ${typeof cause} value`
		throw new Error(`${transition.name}: ${message}`, { cause })
	}
}

/**
 * Drives a statechart table row by row, each row against a context of its own.
 *
 * @typeParam TState - The states the entity moves between.
 * @typeParam TEvent - The events the entity accepts.
 * @typeParam TContext - The fixture the phases drive.
 * @param scenarios - The table to drive, in the order it is written.
 * @param build - The fixture builder, called once per row and awaited when it returns a promise.
 * @returns A promise that resolves after the last row completes.
 * @throws {@link buildRefusal}'s `Error` reading `<name>: build refused` when the row's builder
 * throws or rejects, or whatever {@link executeScenario} throws for the first row whose phases
 * fail. Either way the run stops at that row and the rows after it never start.
 * @remarks The rows run one after another rather than together: a statechart's rows drive one
 * entity on one page, so a parallel run would have them arranging over each other. `build` receives
 * the row it is building for, which is what lets one table mix fixtures.
 *
 * A refusing builder is named for its row the way a failing phase is, because a table's rows build
 * under one test name too. `buildRefusal` owns that sentence, so the harness the browser
 * environment publishes announces the same one rather than a second spelling of it.
 *
 * @example
 * ```ts
 * await executeScenarios(SCENARIOS, () => ({ disclosure: new Disclosure() }))
 * ```
 */
export async function executeScenarios<TState extends string, TEvent extends string, TContext>(
	scenarios: ReadonlyArray<StateScenario<TState, TEvent, TContext>>,
	build: (scenario: StateScenario<TState, TEvent, TContext>) => TContext | Promise<TContext>,
): Promise<void> {
	for (const scenario of scenarios) {
		const context = await captureProduction(() => build(scenario))
		if (context.status === 'rejected') throw buildRefusal(scenario.transition.name, context.reason)
		await executeScenario(scenario, context.value)
	}
}

/**
 * Captures a synchronous or asynchronous producer's value or exact refusal.
 *
 * @example
 * ```ts
 * await captureProduction(() => 7) // { status: 'fulfilled', value: 7 }
 * ```
 */
export async function captureProduction<T>(
	produce: () => T | Promise<T>,
): Promise<Readonly<PromiseSettledResult<T>>> {
	const outcome = await settle(produce)
	return outcome.success
		? { status: 'fulfilled', value: outcome.value }
		: { status: 'rejected', reason: outcome.error }
}

/**
 * Renders a retry value as JSON, plain text, or an unreadable-value marker.
 *
 * @example
 * ```ts
 * renderRetryValue({ ready: false }) // '{"ready":false}'
 * ```
 */
export function renderRetryValue(value: unknown): string {
	const serialized = attempt(() => {
		const text = JSON.stringify(value)
		return text === undefined ? String(value) : text
	})
	if (serialized.success) return serialized.value
	const text = attempt(() => String(value))
	return text.success ? text.value : '[unrenderable]'
}

/**
 * Feeds every text chunk through a parser in order and returns the flattened records.
 *
 * @typeParam T - The decoded record type.
 * @param parser - The incremental chunk parser to feed.
 * @param chunks - The ordered text chunks to decode.
 * @returns The combined records produced across all chunks.
 * @example
 * ```ts
 * import type { ChunkParserInterface } from '@orkestrel/test'
 * import { feedChunks } from '@orkestrel/test'
 *
 * const parser: ChunkParserInterface<string> = { parse: (chunk) => (chunk.length === 0 ? [] : [chunk]) }
 * feedChunks(parser, ['a', '', 'b']) // ['a', 'b']
 * ```
 */
export function feedChunks<T>(
	parser: ChunkParserInterface<T>,
	chunks: readonly string[],
): readonly T[] {
	return chunks.flatMap((chunk) => parser.parse(chunk))
}

/**
 * Slices text into consecutive chunks of at most `size` UTF-16 code units.
 *
 * @param text - The text to slice.
 * @param size - The positive integer slice width in UTF-16 code units.
 * @returns The sliced chunks, or `['']` when `text` is empty.
 * @throws An `Error` reading `Chunk size must be a positive integer` when `size` is not a positive integer.
 * @example
 * ```ts
 * import { sliceChunks } from '@orkestrel/test'
 *
 * sliceChunks('abcde', 2) // ['ab', 'cd', 'e']
 * sliceChunks('', 4) // ['']
 * ```
 */
export function sliceChunks(text: string, size: number): readonly string[] {
	if (!isInteger(size) || size <= 0) throw new Error('Chunk size must be a positive integer')
	if (text.length === 0) return ['']
	const slices: string[] = []
	for (let offset = 0; offset < text.length; offset += size) {
		slices.push(text.slice(offset, offset + size))
	}
	return slices
}

/**
 * Builds deterministic fixed-size and two-way split chunk sequences for chunk-invariance testing.
 *
 * @param text - The text stream to partition across schedules.
 * @param sizes - The positive integer fixed widths; defaults to `[1, 2, 3, 5, 7, 13]` plus `text.length` when non-empty.
 * @returns Each fixed-width slicing followed by every single-cut two-way split `[text.slice(0, cut), text.slice(cut)]`.
 * @throws An `Error` reading `Chunk size must be a positive integer` when any width in `sizes` is not a positive integer.
 * @example
 * ```ts
 * import { buildChunkSequences } from '@orkestrel/test'
 *
 * buildChunkSequences('ab', [1]) // [['a', 'b'], ['', 'ab'], ['a', 'b'], ['ab', '']]
 * ```
 */
export function buildChunkSequences(
	text: string,
	sizes?: readonly number[],
): ReadonlyArray<readonly string[]> {
	const widths = sizes ?? [1, 2, 3, 5, 7, 13, ...(text.length > 0 ? [text.length] : [])]
	return [
		...widths.map((width) => sliceChunks(text, width)),
		...Array.from({ length: text.length + 1 }, (_, cut) => [text.slice(0, cut), text.slice(cut)]),
	]
}

/**
 * Splits text into consecutive non-empty chunks using bounded pseudo-random step sizes.
 *
 * @param text - The text to partition.
 * @param random - A unit-interval generator returning values in `[0, 1)`; out-of-range or non-finite values clamp to `[0, 1]`.
 * @returns Consecutive non-empty slices whose concatenation equals `text`, or `[]` when `text` is empty.
 * @example
 * ```ts
 * import { seededRandom } from '@orkestrel/contract'
 * import { partitionChunks } from '@orkestrel/test'
 *
 * partitionChunks('abcdef', seededRandom(1)).join('') // 'abcdef'
 * ```
 */
export function partitionChunks(text: string, random: () => number): readonly string[] {
	const chunks: string[] = []
	const state = { offset: 0 }
	while (state.offset < text.length) {
		const remaining = text.length - state.offset
		const draw = random()
		const fraction = isFiniteNumber(draw) ? Math.min(1, Math.max(0, draw)) : 0
		const step = Math.min(remaining, Math.max(1, Math.floor(fraction * remaining) + 1))
		chunks.push(text.slice(state.offset, state.offset + step))
		state.offset += step
	}
	return chunks
}
