import type { DisclosureContext } from '../../setup.js'
import type { JSONSafe, SignalRegistration, StatechartStatus } from '@src/core'
import { seededRandom } from '@orkestrel/contract'
import {
	buildChunkSequences,
	buildRefusal,
	buildRetryExhausted,
	captureError,
	captureProduction,
	feedChunks,
	partitionChunks,
	renderRetryValue,
	sliceChunks,
	TIMER_LEAD,
	checkBounds,
	collect,
	collectSelectorClasses,
	collectStream,
	collectTexts,
	createHostileValues,
	createRecorder,
	decodeJSONLines,
	dropRegistration,
	executeScenario,
	executeScenarios,
	flattenHeaders,
	invokeUnchecked,
	readProperty,
	requireValue,
	resolveRoot,
	retryUntil,
	roundTripJSON,
	STATECHART_STATUSES,
	waitForAbort,
	waitForCondition,
	waitForDelay,
	waitForEvent,
	waitForText,
} from '@src/core'
import { describe, expect, expectTypeOf, it } from 'vitest'
import {
	buildDisclosure,
	ignoreEvent,
	createEventListener,
	DISCLOSURE_SCENARIOS,
	MISMATCHED_SCENARIOS,
	readFixtureValue,
	REFUSED_SCENARIO,
	createAsyncSource,
	createStreamSource,
	REFUSAL,
	TestCounter,
	TestLineParser,
	TestValue,
} from '../../setup.js'

// Interfaces rather than type aliases: TypeScript grants an implicit index signature to an alias
// and never to an interface, so only an interface exercises what the `JSONValue` bound rejected.
interface Snapshot {
	readonly id: string
	readonly turns: number
}

interface Session {
	readonly snapshot: Snapshot
	readonly tags: readonly string[]
}

interface Envelope {
	readonly value: object
}

declare const tag: unique symbol

interface Tagged {
	readonly [tag]: string
	readonly id: string
}

describe('waitForDelay', () => {
	it('uses a real timer for the default delay', async () => {
		const resolved = new TestCounter()
		const pending = waitForDelay().then(() => {
			resolved.increment()
		})
		await Promise.resolve()
		expect(resolved.count > 0).toBe(false)
		await expect(pending).resolves.toBeUndefined()
		expect(resolved.count > 0).toBe(true)
	})

	it('waits for the requested delay', async () => {
		const delay = 20
		const floor = delay - TIMER_LEAD
		const start = performance.now()
		await waitForDelay(delay)
		const elapsed = performance.now() - start
		expect(elapsed).toBeGreaterThanOrEqual(floor)
	})
})

describe('waitForAbort', () => {
	it('resolves immediately for an already-aborted signal', async () => {
		const controller = new AbortController()
		controller.abort()

		await expect(waitForAbort(controller.signal)).resolves.toBeUndefined()
	})

	it('parks until the signal aborts', async () => {
		const controller = new AbortController()
		const resolved = new TestCounter()
		const pending = waitForAbort(controller.signal).then(() => {
			resolved.increment()
		})
		await Promise.resolve()
		expect(resolved.count > 0).toBe(false)

		controller.abort()

		await expect(pending).resolves.toBeUndefined()
		expect(resolved.count > 0).toBe(true)
	})
})

describe('waitForCondition', () => {
	it('returns after one immediate read with a zero budget', async () => {
		const reads = new TestCounter()

		await waitForCondition(
			'ready immediately',
			() => {
				reads.increment()
				return true
			},
			{ budget: 0, interval: 50 },
		)

		expect(reads.count).toBe(1)
	})

	it('returns when a later read holds', async () => {
		const reads = new TestCounter()

		await waitForCondition(
			'ready later',
			() => {
				reads.increment()
				return reads.count === 3
			},
			{ interval: 0 },
		)

		expect(reads.count).toBe(3)
	})

	it('awaits an asynchronous condition', async () => {
		await expect(
			waitForCondition('async ready', async () => {
				await Promise.resolve()
				return true
			}),
		).resolves.toBeUndefined()
	})

	it('names the condition and budget when it never holds', async () => {
		await expect(
			waitForCondition('database visible', () => false, { budget: 5, interval: 10 }),
		).rejects.toThrow('Condition "database visible" did not hold within 5ms')
	})

	it('propagates a condition throw unchanged', async () => {
		const thrown = new Error('condition failed')
		const outcome = await captureProduction(async () => {
			await waitForCondition('throwing condition', () => {
				throw thrown
			})
		})
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(caught).toBe(thrown)
	})

	it('rejects an aborted wait with the signal reason and stops reading', async () => {
		const controller = new AbortController()
		const reason = new Error('wait aborted')
		const reads = new TestCounter()
		setTimeout(() => controller.abort(reason), 0)

		const outcome = await captureProduction(async () => {
			await waitForCondition(
				'aborted condition',
				() => {
					reads.increment()
					return false
				},
				{ budget: 100, interval: 20, signal: controller.signal },
			)
		})
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(caught).toBe(reason)
		expect(reads.count).toBe(1)
	})

	it('accepts a true reading taken after the final interval', async () => {
		const reads = new TestCounter()

		await waitForCondition(
			'final reading',
			() => {
				reads.increment()
				return reads.count === 2
			},
			{ budget: 10, interval: 20 },
		)

		expect(reads.count).toBe(2)
	})

	it('refuses invalid budgets and intervals', async () => {
		await expect(
			waitForCondition('invalid budget', () => true, { budget: Number.NaN }),
		).rejects.toThrow('Wait budget')
		await expect(
			waitForCondition('invalid interval', () => true, { interval: -1 }),
		).rejects.toThrow('Wait interval')
	})

	it('rejects immediately when the abort signal fires during the poll interval', async () => {
		const controller = new AbortController()
		const reason = new Error('abort mid-sleep')
		const reads = new TestCounter()
		const started = performance.now()
		setTimeout(() => controller.abort(reason), 10)

		const outcome = await captureProduction(() =>
			waitForCondition(
				'long sleep',
				() => {
					reads.increment()
					return false
				},
				{ budget: 5_000, interval: 2_000, signal: controller.signal },
			),
		)
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(caught).toBe(reason)
		expect(reads.count).toBe(1)
		expect(performance.now() - started).toBeLessThan(500)
	})
})

describe('waitForText', () => {
	it('resolves on the first reading that contains the sentence', async () => {
		const texts = ['Loading', 'Loading', 'Two entries waiting']
		const reads = new TestCounter()

		const settled = await waitForText(
			'the ledger arrives',
			() => {
				const text = texts[Math.min(reads.count, texts.length - 1)] ?? ''
				reads.increment()
				return text
			},
			'Two entries',
			{ interval: 0 },
		)

		expect(settled).toBe('Two entries waiting')
		expect(reads.count).toBe(3)
	})

	// The containing reading is the control: it satisfies the default and must not satisfy `exact`,
	// so a reading that merely carries the sentence cannot pass for one that is the sentence.
	it('demands the whole reading under exact', async () => {
		await expect(
			waitForText('the heading settles', () => 'Ledger totals', 'Ledger', {
				budget: 5,
				interval: 10,
				exact: true,
			}),
		).rejects.toThrow('Condition "the heading settles" did not hold within 5ms')

		await expect(
			waitForText('the heading settles', () => 'Ledger', 'Ledger', { exact: true }),
		).resolves.toBe('Ledger')
	})

	// A screen replacing one sentence with another passes through a frame carrying both, so the
	// reading that carries the arrival and the departure together must not satisfy the wait.
	it('waits past a reading that still carries the departing sentence', async () => {
		const texts = ['Signed out', 'Signed out Signed in', 'Signed in']
		const reads = new TestCounter()

		const settled = await waitForText(
			'the session replaces the prompt',
			() => {
				const text = texts[Math.min(reads.count, texts.length - 1)] ?? ''
				reads.increment()
				return text
			},
			'Signed in',
			{ absent: 'Signed out', interval: 0 },
		)

		expect(settled).toBe('Signed in')
		expect(reads.count).toBe(3)
	})

	it('refuses an empty expectation and an empty departure', async () => {
		await expect(waitForText('anything', () => 'Ready', '')).rejects.toThrow(
			new Error('Text expectation must not be empty'),
		)
		await expect(waitForText('anything', () => 'Ready', 'Ready', { absent: '' })).rejects.toThrow(
			new Error('Text expectation must not be empty'),
		)
	})

	// T3-C7. A departure the expectation itself carries makes the poll unsatisfiable: under `exact`
	// the reading must equal `text` and without it the reading must contain `text`, so either way a
	// reading that satisfies the arrival carries the departure too. The reader tally is what shows
	// the refusal is eager rather than a timeout the budget paid for.
	it('refuses a departure the expectation carries, before it reads anything', async () => {
		const reads = new TestCounter()

		await expect(
			waitForText(
				'the ledger arrives',
				() => {
					reads.increment()
					return 'Two entries waiting'
				},
				'Two entries',
				{ absent: 'entries' },
			),
		).rejects.toThrow(new Error('Text departure must not appear in the text expectation'))

		// A departure equal to the expectation is the same contradiction, and `exact` does not rescue
		// it: a reading that equals `Two entries` carries `Two entries`.
		await expect(
			waitForText(
				'the ledger arrives',
				() => {
					reads.increment()
					return 'Two entries'
				},
				'Two entries',
				{ absent: 'Two entries', exact: true },
			),
		).rejects.toThrow(new Error('Text departure must not appear in the text expectation'))

		expect(reads.count).toBe(0)

		// The control: a departure the expectation does not carry is satisfiable, and the wait takes
		// its readings as it always did, under `exact` and without it alike.
		await expect(
			waitForText('the ledger arrives', () => 'Two entries waiting', 'Two entries', {
				absent: 'Loading',
			}),
		).resolves.toBe('Two entries waiting')
		await expect(
			waitForText('the heading settles', () => 'Ledger', 'Ledger', {
				absent: 'Loading',
				exact: true,
			}),
		).resolves.toBe('Ledger')
	})

	it('propagates a reader throw unchanged', async () => {
		const thrown = new Error('the region is not rendered')
		const outcome = await captureProduction(async () => {
			await waitForText(
				'the region arrives',
				() => {
					throw thrown
				},
				'Ready',
			)
		})
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(caught).toBe(thrown)
	})

	it('names the wait and the budget when the sentence never arrives', async () => {
		await expect(
			waitForText('the ledger arrives', () => 'Loading', 'Two entries', {
				budget: 5,
				interval: 10,
			}),
		).rejects.toThrow('Condition "the ledger arrives" did not hold within 5ms')
	})

	it('rejects an aborted wait with the signal reason', async () => {
		const controller = new AbortController()
		const reason = new Error('journey aborted')
		setTimeout(() => controller.abort(reason), 0)

		const outcome = await captureProduction(async () => {
			await waitForText('the ledger arrives', () => 'Loading', 'Two entries', {
				budget: 100,
				interval: 20,
				signal: controller.signal,
			})
		})
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(caught).toBe(reason)
	})

	it('refuses an invalid bound through the wait family', async () => {
		await expect(
			waitForText('invalid budget', () => 'Ready', 'Ready', { budget: Number.NaN }),
		).rejects.toThrow('Wait budget')
	})
})

describe('retryUntil', () => {
	it('exhausts a synchronous producer failure before its queued abort runs', async () => {
		const controller = new AbortController()
		const producer = new Error('producer refused')
		const abort = new Error('queued abort')
		const pending = retryUntil(
			'synchronous refusal',
			() => {
				queueMicrotask(() => controller.abort(abort))
				throw producer
			},
			() => true,
			{ attempts: 1, budget: 60_000, signal: controller.signal },
		)
		const outcome = await captureProduction(() => pending)
		if (outcome.status !== 'rejected') throw new Error('Expected attempt exhaustion')
		expect(outcome.reason).toBeInstanceOf(Error)
		if (!(outcome.reason instanceof Error)) throw new Error('Expected an exhaustion error')
		expect(outcome.reason.message).toBe(
			'Retry "synchronous refusal" did not succeed within 1 attempts',
		)
		expect(outcome.reason.cause).toBe(producer)
		expect(outcome.reason).not.toBe(abort)
		expect(controller.signal.reason).toBe(abort)
	})

	it('returns after the first satisfying attempt', async () => {
		const calls = new TestCounter()

		const value = await retryUntil(
			'first value',
			() => {
				calls.increment()
				return 'ready'
			},
			(candidate) => candidate === 'ready',
		)

		expect(value).toBe('ready')
		expect(calls.count).toBe(1)
	})

	it('returns a value from a later attempt', async () => {
		const calls = new TestCounter()

		const value = await retryUntil(
			'later value',
			() => {
				calls.increment()
				return calls.count
			},
			(candidate) => candidate === 3,
			{ interval: 0 },
		)

		expect(value).toBe(3)
		expect(calls.count).toBe(3)
	})

	it('rejects when the attempt bound is exhausted', async () => {
		await expect(
			retryUntil('attempt limit', () => false, Boolean, {
				attempts: 2,
				budget: 100,
				interval: 0,
			}),
		).rejects.toThrow('Retry "attempt limit" did not succeed within 2 attempts')
	})

	it('rejects when the time budget is exhausted', async () => {
		const calls = new TestCounter()
		await expect(
			retryUntil(
				'time limit',
				() => {
					calls.increment()
					return false
				},
				Boolean,
				{ attempts: 1, budget: 0, interval: 10 },
			),
		).rejects.toThrow('Retry "time limit" did not succeed within 0ms')
		expect(calls.count).toBe(1)
	})

	it('names the last produced value when exhausted', async () => {
		const reading = new TestValue('earlier')
		await expect(
			retryUntil(
				'last value',
				() => {
					const current = reading.value
					reading.value = 'latest'
					return current
				},
				() => false,
				{ attempts: 2, budget: 100, interval: 0 },
			),
		).rejects.toThrow('last value: "latest"')
	})

	it('bounds the rendered last value in the exhaustion message', async () => {
		const outcome = await captureProduction(async () => {
			await retryUntil(
				'bounded value',
				() => 'x'.repeat(400),
				() => false,
				{
					attempts: 1,
					budget: 100,
				},
			)
		})
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(caught).toBeInstanceOf(Error)
		if (!(caught instanceof Error)) throw new Error('Expected a retry error')
		expect(caught.message).toContain('...')
		expect(caught.message.length).toBeLessThan(300)
	})

	it('returns the exact satisfying value', async () => {
		const expected = { status: 'ready' }
		const value = await retryUntil(
			'object value',
			() => expected,
			() => true,
		)

		expect(value).toBe(expected)
	})

	it('counts producer throws and uses the last error as the exhaustion cause', async () => {
		const first = new Error('first failure')
		const last = new Error('last failure')
		const calls = new TestCounter()
		const outcome = await captureProduction(async () => {
			await retryUntil(
				'throwing producer',
				() => {
					calls.increment()
					throw calls.count === 1 ? first : last
				},
				() => true,
				{ attempts: 2, budget: 100, interval: 0 },
			)
		})
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(calls.count).toBe(2)
		expect(caught).toBeInstanceOf(Error)
		if (!(caught instanceof Error)) throw new Error('Expected a retry error')
		expect(caught.cause).toBe(last)
	})

	it('propagates a predicate throw unchanged', async () => {
		const thrown = new Error('predicate failed')
		const outcome = await captureProduction(async () => {
			await retryUntil(
				'throwing predicate',
				() => 'value',
				() => {
					throw thrown
				},
			)
		})
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(caught).toBe(thrown)
	})

	it('rejects an aborted retry with the signal reason', async () => {
		const controller = new AbortController()
		const reason = new Error('retry aborted')
		const calls = new TestCounter()
		setTimeout(() => controller.abort(reason), 0)

		const outcome = await captureProduction(async () => {
			await retryUntil(
				'aborted retry',
				() => {
					calls.increment()
					return false
				},
				Boolean,
				{ budget: 100, interval: 20, signal: controller.signal },
			)
		})
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(caught).toBe(reason)
		expect(calls.count).toBe(1)
	})

	it('rejects immediately when the abort signal fires during the retry interval', async () => {
		const controller = new AbortController()
		const reason = new Error('retry abort mid-sleep')
		const calls = new TestCounter()
		const started = performance.now()
		setTimeout(() => controller.abort(reason), 10)

		const outcome = await captureProduction(() =>
			retryUntil(
				'long retry sleep',
				() => {
					calls.increment()
					return false
				},
				Boolean,
				{ budget: 5_000, interval: 2_000, signal: controller.signal },
			),
		)
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(caught).toBe(reason)
		expect(calls.count).toBe(1)
		expect(performance.now() - started).toBeLessThan(500)
	})
})

describe('waitForEvent', () => {
	it('resolves with the exact delivered tuple', async () => {
		const subscription = new TestValue<((name: string, count: number) => void) | undefined>(
			undefined,
		)
		const pending = waitForEvent<[name: string, count: number]>((listener) => {
			subscription.value = listener
		}, 'job completed')
		const deliver = subscription.value
		if (deliver === undefined) throw new Error('Expected an event listener')

		deliver('ready', 2)

		await expect(pending).resolves.toStrictEqual(['ready', 2])
	})

	it('names the event and budget on timeout and invokes cleanup', async () => {
		const cleanups = new TestCounter()
		const pending = waitForEvent(
			() => () => {
				cleanups.increment()
			},
			'worker exit',
			{ budget: 5 },
		)

		await expect(pending).rejects.toThrow('Event "worker exit" was not delivered within 5ms')
		expect(cleanups.count).toBe(1)
	})

	it('rejects with the abort reason and invokes cleanup', async () => {
		const controller = new AbortController()
		const reason = new Error('event aborted')
		const cleanups = new TestCounter()
		const pending = waitForEvent(
			() => () => {
				cleanups.increment()
			},
			'aborted event',
			{ budget: 100, signal: controller.signal },
		)

		controller.abort(reason)

		const outcome = await captureProduction(async () => {
			await pending
		})
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason
		expect(caught).toBe(reason)
		expect(cleanups.count).toBe(1)
	})

	it('ignores a second delivery after settlement', async () => {
		const pending = waitForEvent<[value: string]>((listener) => {
			listener('first')
			listener('second')
		}, 'first delivery')

		await expect(pending).resolves.toStrictEqual(['first'])
	})
})

describe('decodeJSONLines', () => {
	it('returns an empty array for empty input', () => {
		expect(decodeJSONLines('')).toStrictEqual([])
	})

	it('ignores a trailing newline', () => {
		expect(decodeJSONLines('{"ready":true}\n')).toStrictEqual([{ ready: true }])
	})

	it('accepts CRLF input', () => {
		expect(decodeJSONLines('1\r\n2\r\n')).toStrictEqual([1, 2])
	})

	it('preserves line order', () => {
		expect(decodeJSONLines('{"position":3}\n{"position":1}\n{"position":2}')).toStrictEqual([
			{ position: 3 },
			{ position: 1 },
			{ position: 2 },
		])
	})

	it('decodes primitive lines', () => {
		expect(decodeJSONLines('"entry"\n7\ntrue\nnull')).toStrictEqual(['entry', 7, true, null])
	})

	it('names a malformed physical line and keeps the native syntax error as cause', () => {
		const caught = captureError(() => {
			decodeJSONLines('{}\n\n{')
		})

		expect(caught).toBeInstanceOf(Error)
		if (!(caught instanceof Error)) throw new Error('Expected a JSON Lines error')
		expect(caught.message).toBe('Invalid JSON on line 3')
		expect(caught.cause).toBeInstanceOf(SyntaxError)
	})
})

describe('captureError', () => {
	it('invokes a completing thunk exactly once', () => {
		const count = new TestCounter()
		captureError(() => {
			count.increment()
		})

		expect(count.count).toBe(1)
	})

	it('returns undefined when the thunk does not throw', () => {
		expect(captureError(() => 'completed')).toBeUndefined()
	})

	it('returns the exact thrown value', () => {
		const thrown = { code: 'control' }
		expect(
			captureError(() => {
				throw thrown
			}),
		).toBe(thrown)
	})
})

describe('invokeUnchecked', () => {
	it('invokes a callable and returns its result', () => {
		const result = invokeUnchecked<number>(undefined, Math.max, [3, 7, 2])

		expect(result).toBe(7)
	})

	it('throws TypeError for every hostile non-callable', () => {
		for (const [index, value] of createHostileValues().entries()) {
			expect(
				() => invokeUnchecked<unknown>(undefined, value, []),
				`hostile value ${index}`,
			).toThrow(TypeError)
		}
	})
})

describe('readProperty', () => {
	it('reads an object property under the caller-owned type', () => {
		const value = readProperty<string>({ name: 'fixture' }, 'name')

		expect(value).toBe('fixture')
	})

	it('throws TypeError for primitive targets', () => {
		for (const value of [undefined, null, true, 1, 'text', 1n, Symbol('value')]) {
			expect(() => readProperty<unknown>(value, 'name')).toThrow(TypeError)
		}
	})
})

describe('flattenHeaders', () => {
	it('normalizes every HeadersInit form to equal frozen records', () => {
		const record = flattenHeaders({ 'X-Test': 'value', Accept: 'text/plain' })
		const entries = flattenHeaders([
			['X-Test', 'value'],
			['Accept', 'text/plain'],
		])
		const headers = flattenHeaders(new Headers({ 'X-Test': 'value', Accept: 'text/plain' }))

		expect(record).toStrictEqual({ accept: 'text/plain', 'x-test': 'value' })
		expect(entries).toStrictEqual(record)
		expect(headers).toStrictEqual(record)
		expect(Object.isFrozen(record)).toBe(true)
		expect(Object.getPrototypeOf(record)).toBe(Object.prototype)
	})

	it('throws for an invalid header name', () => {
		expect(() => flattenHeaders({ 'bad header': 'value' })).toThrow(TypeError)
	})
})

describe('requireValue', () => {
	it('returns zero when it is present', () => {
		expect(requireValue(0)).toBe(0)
	})

	it('returns an empty string when it is present', () => {
		expect(requireValue('')).toBe('')
	})

	it('returns false when it is present', () => {
		expect(requireValue(false)).toBe(false)
	})

	it('throws for null with the requested message', () => {
		expect(() => requireValue(null, 'null control')).toThrow('null control')
	})

	it('throws for undefined with the requested message', () => {
		expect(() => requireValue(undefined, 'undefined control')).toThrow('undefined control')
	})

	it('uses the default message when none is requested', () => {
		expect(() => requireValue(undefined)).toThrow('Value is required')
	})
})

describe('collect', () => {
	it('returns an empty array for an empty async iterable', async () => {
		await expect(collect(createAsyncSource([]))).resolves.toStrictEqual([])
	})

	it('preserves iteration order', async () => {
		await expect(collect(createAsyncSource([3, 1, 2]))).resolves.toStrictEqual([3, 1, 2])
	})
})

describe('collectStream', () => {
	it('returns an empty array for an empty stream', async () => {
		await expect(collectStream(createStreamSource([]))).resolves.toStrictEqual([])
	})

	it('preserves stream order', async () => {
		await expect(
			collectStream(createStreamSource(['third', 'first', 'second'])),
		).resolves.toStrictEqual(['third', 'first', 'second'])
	})

	it('releases the reader lock after collection', async () => {
		const stream = createStreamSource(['value'])
		await collectStream(stream)

		expect(stream.locked).toBe(false)
	})
})

describe('roundTripJSON', () => {
	it('refuses opaque object and symbol-keyed members in its type projection', () => {
		expectTypeOf<JSONSafe<Envelope>['value']>().toEqualTypeOf<never>()
		expectTypeOf<JSONSafe<Tagged>[typeof tag]>().toEqualTypeOf<never>()
	})

	it('rejects a raw JSON non-finite number and an ordinary nested non-finite number', () => {
		const rawJSON: unknown = Reflect.get(JSON, 'rawJSON')
		if (typeof rawJSON !== 'function') throw new Error('JSON.rawJSON is required')
		const raw: unknown = rawJSON('1e400')

		expect(() => Reflect.apply(roundTripJSON, undefined, [raw])).toThrow(
			'JSON values must contain finite numbers',
		)
		expect(() => roundTripJSON({ nested: Number.POSITIVE_INFINITY })).toThrow(
			'JSON values must contain finite numbers',
		)
	})

	it('copies an interface-typed value', () => {
		const snapshot: Snapshot = { id: 'a', turns: 2 }
		const copy: Snapshot = roundTripJSON(snapshot)

		expect(copy).toStrictEqual({ id: 'a', turns: 2 })
		expect(copy).not.toBe(snapshot)
	})

	it('copies a nested interface-typed value with fresh references', () => {
		const session: Session = { snapshot: { id: 'a', turns: 2 }, tags: ['x', 'y'] }
		const copy: Session = roundTripJSON(session)

		expect(copy).toStrictEqual({ snapshot: { id: 'a', turns: 2 }, tags: ['x', 'y'] })
		expect(copy.snapshot).not.toBe(session.snapshot)
		expect(copy.tags).not.toBe(session.tags)
	})

	it('rejects a non-finite number inside an interface-typed value', () => {
		const session: Session = { snapshot: { id: 'a', turns: Number.NaN }, tags: [] }

		expect(() => roundTripJSON(session)).toThrow('JSON values must contain finite numbers')
	})

	it('copies a record of unknown values and refuses a non-finite number inside one', () => {
		// `JSONSafe` passes `unknown` through, so `Record<string, unknown>` satisfies the bound and
		// its values are the runtime check's job. The compile-time half of that claim is not
		// assertable here: this suite has no type-level project.
		const record: Record<string, unknown> = { flag: true, nested: { count: 2 }, tags: ['x'] }
		const copy: Record<string, unknown> = roundTripJSON(record)

		expect(copy).toStrictEqual({ flag: true, nested: { count: 2 }, tags: ['x'] })
		expect(copy).not.toBe(record)
		expect(copy['nested']).not.toBe(record['nested'])

		const invalid: Record<string, unknown> = { nested: { deep: [Number.NaN] } }
		expect(() => roundTripJSON(invalid)).toThrow('JSON values must contain finite numbers')
	})

	it('refuses undefined, a function, and a symbol at depth under an unknown member', () => {
		const message = 'JSON values must not contain undefined, functions, or symbols'
		const absent: Record<string, unknown> = { nested: { deep: [undefined] } }
		const called: Record<string, unknown> = { nested: { deep: [readFixtureValue] } }
		const keyed: Record<string, unknown> = { nested: { deep: [Symbol('control')] } }
		const omitted: Record<string, unknown> = { nested: { deep: undefined } }

		expect(() => roundTripJSON(absent)).toThrow(message)
		expect(() => roundTripJSON(called)).toThrow(message)
		expect(() => roundTripJSON(keyed)).toThrow(message)
		// An object member holding `undefined` is the case plain `JSON.stringify` drops silently.
		expect(() => roundTripJSON(omitted)).toThrow(message)

		// The control: the same shape carrying JSON values round-trips.
		expect(roundTripJSON({ nested: { deep: ['value'] } })).toStrictEqual({
			nested: { deep: ['value'] },
		})
	})

	it('copies a Date under an unknown member as its serialized string', () => {
		// `toJSON` runs before the replacer sees the value, so a Date arrives as a string and is
		// copied rather than refused. That is the ruling, not an oversight.
		const value: Record<string, unknown> = { at: new Date(0), nested: { at: new Date(86_400_000) } }
		const copy: Record<string, unknown> = roundTripJSON(value)

		expect(copy).toStrictEqual({
			at: '1970-01-01T00:00:00.000Z',
			nested: { at: '1970-01-02T00:00:00.000Z' },
		})
		expect(copy['at']).not.toBeInstanceOf(Date)
	})

	it('returns an equal value with fresh object and array references', () => {
		const value = { enabled: false, nested: ['value', 0, null] }
		const copy = roundTripJSON(value)

		expect(copy).toStrictEqual({ enabled: false, nested: ['value', 0, null] })
		expect(copy).not.toBe(value)
		expect(copy.nested).not.toBe(value.nested)
	})

	it('normalizes negative zero to zero', () => {
		const copy = roundTripJSON(-0)

		expect(copy).toBe(0)
		expect(Object.is(copy, -0)).toBe(false)
	})

	it('copies large arrays and objects without exceeding the argument limit', () => {
		const values = Array.from({ length: 300_000 }, () => 0)
		const object = Object.fromEntries(values.map((_value, index) => [String(index), 0]))

		expect(roundTripJSON(values)).toHaveLength(values.length)
		expect(Object.keys(roundTripJSON(object))).toHaveLength(values.length)
	})

	it('rejects non-finite numbers at every depth', () => {
		expect(() => roundTripJSON(Number.NaN)).toThrow('JSON values must contain finite numbers')
		expect(() => roundTripJSON(Number.POSITIVE_INFINITY)).toThrow(
			'JSON values must contain finite numbers',
		)
		expect(() => roundTripJSON(Number.NEGATIVE_INFINITY)).toThrow(
			'JSON values must contain finite numbers',
		)
		expect(() => roundTripJSON([0, Number.NaN])).toThrow('JSON values must contain finite numbers')
		expect(() => roundTripJSON({ nested: Number.POSITIVE_INFINITY })).toThrow(
			'JSON values must contain finite numbers',
		)
		expect(roundTripJSON({ nested: [0, 1.5, -2] })).toStrictEqual({ nested: [0, 1.5, -2] })
	})
})

describe('checkBounds', () => {
	it('accepts a zero and a positive bound', () => {
		expect(checkBounds('Wait', 0, 0)).toBeUndefined()
		expect(checkBounds('Wait', 1000, 10)).toBeUndefined()
	})

	it('names its subject in each refusal and refuses the budget before the interval', () => {
		expect(() => checkBounds('Retry', -1, 10)).toThrow(
			new Error('Retry budget must be finite and non-negative'),
		)
		expect(() => checkBounds('Event', Number.NaN, 10)).toThrow(
			new Error('Event budget must be finite and non-negative'),
		)
		expect(() => checkBounds('Socket', Number.POSITIVE_INFINITY, 10)).toThrow(
			new Error('Socket budget must be finite and non-negative'),
		)
		expect(() => checkBounds('Scratch', 1000, -1)).toThrow(
			new Error('Scratch interval must be finite and non-negative'),
		)
		expect(() => checkBounds('Upgrade', 1000, Number.NaN)).toThrow(
			new Error('Upgrade interval must be finite and non-negative'),
		)
		// Both bounds are invalid, and the budget is the one named, so the order is fixed.
		expect(() => checkBounds('Wait', -1, -1)).toThrow(
			new Error('Wait budget must be finite and non-negative'),
		)
	})
})

describe('buildRetryExhausted', () => {
	it('returns the error unthrown, carrying the cause by identity', () => {
		const cause = new Error('registry unreachable')
		const built = buildRetryExhausted('registry answers', 30, 31, undefined, cause)

		expect(built).toBeInstanceOf(Error)
		expect(built.message).toBe('Retry "registry answers" did not succeed within 30ms (waited 31ms)')
		expect(built.cause === cause).toBe(true)
	})

	it('appends the last value only when the retry produced one', () => {
		expect(buildRetryExhausted('health answers', 30, 31, '"starting"', undefined).message).toBe(
			'Retry "health answers" did not succeed within 30ms (waited 31ms) (last value: "starting")',
		)
		expect(
			buildRetryExhausted('health answers', 30, 31, undefined, undefined).cause,
		).toBeUndefined()
	})
})

describe('dropRegistration', () => {
	it('drops the registration naming the installed listener and aborts its cleanup', () => {
		const cleanup = new AbortController()
		const listener: EventListener = ignoreEvent
		const installed = createEventListener()
		const other = createEventListener()
		const kept: SignalRegistration = [listener, other, false, undefined]
		const registrations: SignalRegistration[] = [kept, [listener, installed, true, cleanup]]

		const dropped = dropRegistration(registrations, installed)

		expect(dropped?.[1] === installed).toBe(true)
		expect(dropped?.[2]).toBe(true)
		expect(cleanup.signal.aborted).toBe(true)
		expect(registrations).toStrictEqual([kept])
	})

	it('drops an unscoped registration, which carries no cleanup to abort', () => {
		const installed = createEventListener()
		const listener: EventListener = ignoreEvent
		const registrations: SignalRegistration[] = [[listener, installed, false, undefined]]

		expect(dropRegistration(registrations, installed)?.[3]).toBeUndefined()
		expect(registrations).toStrictEqual([])
	})

	it('answers undefined for a listener the list does not hold and changes nothing', () => {
		const listener: EventListener = ignoreEvent
		const installed = createEventListener()
		const absent = createEventListener()
		const registrations: SignalRegistration[] = [[listener, installed, false, undefined]]

		expect(dropRegistration(registrations, absent)).toBeUndefined()
		expect(registrations.length).toBe(1)
		expect(dropRegistration([], absent)).toBeUndefined()
	})
})

describe('resolveRoot', () => {
	it('returns a URL one directory above the calling file', () => {
		const root = resolveRoot(import.meta)

		expect(root).toBeInstanceOf(URL)
		expect(root.pathname.endsWith('/tests/src/')).toBe(true)
		expect(root.pathname.includes('/tests/src/core/')).toBe(false)
	})
})

// The statechart cases drive one real entity rather than a scripted stand-in: a disclosure that is
// closed or open and accepts a show or a hide. The scenarios sit at module scope so each phase reads
// its subject from its own parameters, which is the shape the published contract asks a consumer for.
// T3-C12. One spelling of a refused build, reached by the bare runner here and by the browser
// harness in `tests/src/browser/journeys/factories.test.ts`.
describe('buildRefusal', () => {
	it('opens the message with the row name and carries the refusal by identity', () => {
		const cause = new Error('no fixture')
		const built = buildRefusal('closed opens through the summary', cause)

		expect(built).toBeInstanceOf(Error)
		expect(built.message).toBe('closed opens through the summary: build refused')
		expect(built.cause === cause).toBe(true)
	})

	// The runner raises this one rather than writing the sentence again, so a respelling in either
	// place moves both readings together.
	it('is the sentence the bare runner raises for a refused row', async () => {
		const refusal = new Error('no fixture')

		const pending = executeScenarios(MISMATCHED_SCENARIOS, () => {
			throw refusal
		})
		const thrown = await pending.catch((error: unknown) => error)

		const failure = requireValue(thrown instanceof Error ? thrown : undefined)
		expect(failure.message).toBe(buildRefusal('show leaves it closed', refusal).message)
		expect(failure.cause === refusal).toBe(true)
	})
})

describe('executeScenario', () => {
	it('drives arrange, act, and assert in order, each against its own part of the transition', async () => {
		const trail = createRecorder<readonly [phase: string, subject: string]>()
		const context = buildDisclosure(trail, waitForDelay, (actual, expected) => {
			expect(actual).toBe(expected)
		})

		await executeScenario(requireValue(DISCLOSURE_SCENARIOS[0]), context)

		expect(trail.calls).toStrictEqual([
			['arrange', 'closed'],
			['act', 'show'],
			['assert', 'open'],
		])
		expect(context.disclosure.state).toBe('open')
	})

	it('arranges the from state before the event is applied', async () => {
		const trail = createRecorder<readonly [phase: string, subject: string]>()
		const context = buildDisclosure(trail, waitForDelay, (actual, expected) => {
			expect(actual).toBe(expected)
		})

		await executeScenario(requireValue(DISCLOSURE_SCENARIOS[1]), context)

		expect(trail.calls).toStrictEqual([
			['arrange', 'open'],
			['act', 'hide'],
			['assert', 'closed'],
		])
		expect(context.disclosure.state).toBe('closed')
	})

	it('names the failing row and keeps the assertion it failed on as the cause', async () => {
		const trail = createRecorder<readonly [phase: string, subject: string]>()

		const pending = executeScenario(
			requireValue(MISMATCHED_SCENARIOS[0]),
			buildDisclosure(trail, waitForDelay, (actual, expected) => {
				expect(actual).toBe(expected)
			}),
		)
		const thrown = await pending.catch((error: unknown) => error)

		expect(thrown).toBeInstanceOf(Error)
		const failure = requireValue(thrown instanceof Error ? thrown : undefined)
		expect(failure.message.startsWith('show leaves it closed: ')).toBe(true)
		expect(failure.cause).toBeInstanceOf(Error)
		expect(trail.calls).toStrictEqual([
			['arrange', 'closed'],
			['act', 'show'],
			['assert', 'closed'],
		])
	})

	it('names a non-error throw by its type and hands the value back as the cause', async () => {
		const trail = createRecorder<readonly [phase: string, subject: string]>()

		const pending = executeScenario(
			REFUSED_SCENARIO,
			buildDisclosure(trail, waitForDelay, (actual, expected) => {
				expect(actual).toBe(expected)
			}),
		)
		const thrown = await pending.catch((error: unknown) => error)

		const failure = requireValue(thrown instanceof Error ? thrown : undefined)
		expect(failure.message).toBe('arrange refuses: threw a non-error object value')
		expect(failure.cause).toBe(REFUSAL)
		expect(trail.count).toBe(0)
	})
})

describe('executeScenarios', () => {
	it('drives every row in written order, each against a context of its own', async () => {
		const trail = createRecorder<readonly [phase: string, subject: string]>()
		const contexts = createRecorder<readonly [context: DisclosureContext]>()

		await executeScenarios(DISCLOSURE_SCENARIOS, () => {
			const context = buildDisclosure(trail, waitForDelay, (actual, expected) => {
				expect(actual).toBe(expected)
			})
			contexts.handler(context)
			return context
		})

		expect(trail.calls).toStrictEqual([
			['arrange', 'closed'],
			['act', 'show'],
			['assert', 'open'],
			['arrange', 'open'],
			['act', 'hide'],
			['assert', 'closed'],
		])
		expect(contexts.count).toBe(2)
		expect(requireValue(contexts.calls[0])[0]).not.toBe(requireValue(contexts.calls[1])[0])
	})

	it('builds each context for the row it is about to drive, and awaits a promised one', async () => {
		const trail = createRecorder<readonly [phase: string, subject: string]>()
		const rows = createRecorder<readonly [name: string]>()

		await executeScenarios(DISCLOSURE_SCENARIOS, async (scenario) => {
			rows.handler(scenario.transition.name)
			await waitForDelay()
			return buildDisclosure(trail, waitForDelay, (actual, expected) => {
				expect(actual).toBe(expected)
			})
		})

		expect(rows.calls).toStrictEqual([['closed opens on show'], ['open closes on hide']])
		expect(trail.calls.map(([phase]) => phase)).toStrictEqual([
			'arrange',
			'act',
			'assert',
			'arrange',
			'act',
			'assert',
		])
	})

	it('stops at the first failing row and never starts the rows after it', async () => {
		const trail = createRecorder<readonly [phase: string, subject: string]>()

		const pending = executeScenarios([...MISMATCHED_SCENARIOS, ...DISCLOSURE_SCENARIOS], () => {
			return buildDisclosure(trail, waitForDelay, (actual, expected) => {
				expect(actual).toBe(expected)
			})
		})
		const thrown = await pending.catch((error: unknown) => error)

		const failure = requireValue(thrown instanceof Error ? thrown : undefined)
		expect(failure.message.startsWith('show leaves it closed: ')).toBe(true)
		expect(trail.calls).toStrictEqual([
			['arrange', 'closed'],
			['act', 'show'],
			['assert', 'closed'],
		])
	})

	it('names the row whose builder refused and hands the refusal back as the cause', async () => {
		const trail = createRecorder<readonly [phase: string, subject: string]>()
		const rows = createRecorder<readonly [name: string]>()

		const pending = executeScenarios(DISCLOSURE_SCENARIOS, (scenario) => {
			rows.handler(scenario.transition.name)
			if (scenario.transition.name === 'open closes on hide') throw REFUSAL
			return buildDisclosure(trail, waitForDelay, (actual, expected) => {
				expect(actual).toBe(expected)
			})
		})
		const thrown = await pending.catch((error: unknown) => error)

		const failure = requireValue(thrown instanceof Error ? thrown : undefined)
		expect(failure.message).toBe('open closes on hide: build refused')
		expect(failure.cause).toBe(REFUSAL)
		expect(rows.calls).toStrictEqual([['closed opens on show'], ['open closes on hide']])
		// The refused row runs no phase of its own, and the row before it ran all three.
		expect(trail.calls.map(([phase]) => phase)).toStrictEqual(['arrange', 'act', 'assert'])
	})

	it('names the row whose promised builder rejected and never builds the rows after it', async () => {
		const trail = createRecorder<readonly [phase: string, subject: string]>()
		const rows = createRecorder<readonly [name: string]>()
		const refusal = new Error('no fixture')

		const pending = executeScenarios(DISCLOSURE_SCENARIOS, async (scenario) => {
			rows.handler(scenario.transition.name)
			await waitForDelay()
			throw refusal
		})
		const thrown = await pending.catch((error: unknown) => error)

		const failure = requireValue(thrown instanceof Error ? thrown : undefined)
		expect(failure.message).toBe('closed opens on show: build refused')
		expect(failure.cause).toBe(refusal)
		expect(rows.calls).toStrictEqual([['closed opens on show']])
		expect(trail.count).toBe(0)
	})
})

describe('collectSelectorClasses', () => {
	it('reads every selector token, excludes quoted and attribute text, and decodes escapes', () => {
		expect(
			collectSelectorClasses(
				'.panel.active:is(.child, .other):not([title=".false"]) > .-offset, .panel',
			),
		).toStrictEqual(['-offset', 'active', 'child', 'other', 'panel'])
		expect(
			collectSelectorClasses(
				String.raw`.\31 0, .a\:b, .\000061 lpha, .x\00002e y, .café, .\0 , .\110000 `,
			),
		).toStrictEqual(['10', 'a:b', 'alpha', 'café', 'x.y', '\uFFFD'])
		expect(
			collectSelectorClasses(
				String.raw`[title='escaped\' .false'][data-value=\.ignored] .real /* .comment */ :lang('.string')`,
			),
		).toStrictEqual(['real'])
		expect(
			collectSelectorClasses(String.raw`type\.not-a-class #id\.not-a-class .actual`),
		).toStrictEqual(['actual'])
		expect(collectSelectorClasses('')).toStrictEqual([])
	})

	it('counts a class opening with an underscore, a hyphen, or a non-ASCII letter', () => {
		expect(
			collectSelectorClasses('._private, .-offset, .--token, .élan, .\u{1F600}'),
		).toStrictEqual(['--token', '-offset', '_private', 'élan', '\u{1F600}'])
	})

	it('refuses a selector whose delimiters, escapes, or alphabet cannot be read whole', () => {
		for (const selector of [
			'.valid { color: red }',
			'.valid[',
			'.valid]',
			'.valid:not(',
			'.valid)',
			'.valid\\',
			'.1bad',
			'.valid/*',
			'.valid[title="x]',
			'.valid[[]]',
		]) {
			expect(() => collectSelectorClasses(selector)).toThrow(`Unreadable selector: ${selector}`)
		}
	})
})

describe('collectTexts', () => {
	const result = {
		message: 'ready',
		trace: ['step one'],
		parts: [{ label: 'a' }, { label: 'b' }],
	}

	it('collects every string value depth-first with array entries in index order', () => {
		expect(collectTexts(result)).toStrictEqual(['ready', 'step one', 'a', 'b'])
	})

	it('places each record key before the texts beneath it when keyed', () => {
		expect(collectTexts(result, { keyed: true })).toStrictEqual([
			'message',
			'ready',
			'trace',
			'step one',
			'parts',
			'label',
			'a',
			'label',
			'b',
		])
	})

	it('drops a named key and everything beneath it', () => {
		expect(collectTexts(result, { exclude: ['trace'] })).toStrictEqual(['ready', 'a', 'b'])
		expect(
			collectTexts({ parts: [{ trace: 'hidden', label: 'shown' }] }, { exclude: ['trace'] }),
		).toStrictEqual(['shown'])
		expect(collectTexts(result, { keyed: true, exclude: ['parts'] })).toStrictEqual([
			'message',
			'ready',
			'trace',
			'step one',
		])
	})

	it('returns the string itself for a string and nothing for other values', () => {
		expect(collectTexts('text')).toStrictEqual(['text'])
		expect(collectTexts('text', { keyed: true })).toStrictEqual(['text'])
		expect(
			collectTexts([
				1,
				Number.NaN,
				-0,
				true,
				null,
				undefined,
				1n,
				Symbol('label'),
				() => 'label',
				new Date(0),
				Object.assign(new Date(0), { label: 'stamp' }),
				new Map([['key', 'value']]),
				new Set(['member']),
			]),
		).toStrictEqual([])
		expect(collectTexts({})).toStrictEqual([])
		expect(collectTexts([])).toStrictEqual([])
	})

	it('reads a shared reference once and ends a cycle', () => {
		const shared = ['shared']
		const cyclic: Record<string, unknown> = { name: 'loop' }
		cyclic.self = cyclic

		expect(collectTexts({ first: shared, second: shared })).toStrictEqual(['shared'])
		expect(collectTexts({ first: shared, middle: 'between', second: shared })).toStrictEqual([
			'shared',
			'between',
		])
		expect(collectTexts(cyclic)).toStrictEqual(['loop'])
		expect(collectTexts(cyclic, { keyed: true })).toStrictEqual(['name', 'loop', 'self'])
	})

	it('reads a wide array and a deep nest without exhausting the stack or the argument limit', () => {
		const wide = Array.from({ length: 200_000 }, () => 'x')
		const deep = Array.from({ length: 20_000 }).reduce<unknown>((inner) => [inner], 'bottom')

		expect(collectTexts(wide)).toHaveLength(200_000)
		expect(collectTexts(deep)).toStrictEqual(['bottom'])
	})

	it('keeps the same text each time it appears under different keys', () => {
		expect(collectTexts({ a: 'same', b: 'same' })).toStrictEqual(['same', 'same'])
	})
})

describe('STATECHART_STATUSES', () => {
	// The tuple and `StatechartStatus` are two spellings of one set, and either can be edited without
	// the other. The type assertion fails the typecheck where they disagree in either direction; the
	// record's keys come from the union and the comparison fails the run where a member is missing
	// from one side; and the ordered literal fails where the run order is rewritten.
	it('lists exactly the statuses the union names, in the order a run passes through', () => {
		const named: Record<StatechartStatus, true> = {
			pending: true,
			idle: true,
			running: true,
			passed: true,
			failed: true,
		}

		expectTypeOf<StatechartStatus>().toEqualTypeOf<(typeof STATECHART_STATUSES)[number]>()
		expect([...STATECHART_STATUSES].sort()).toStrictEqual(Object.keys(named).sort())
		expect([...STATECHART_STATUSES]).toStrictEqual([
			'pending',
			'idle',
			'running',
			'passed',
			'failed',
		])
	})

	// T3-C16. The transcribed `@example` from `src/core/constants.ts`: the terminal pair is reached
	// by name, so a gate that copies the form keeps the pair it asked for if the tuple ever gains a
	// member, and a name the union does not carry fails the typecheck here.
	it('reaches the terminal pair by name rather than by a tuple index', () => {
		const terminal = new Set<StatechartStatus>(['passed', 'failed'])

		expect(terminal.has('running')).toBe(false)
		expect([...terminal]).toStrictEqual(['passed', 'failed'])
		expect([...terminal].every((member) => STATECHART_STATUSES.includes(member))).toBe(true)
	})
})
describe('captureProduction', () => {
	it('preserves a returned value and a thrown undefined across asynchronous settlement', async () => {
		const value = { ready: true }
		expect(await captureProduction(() => value)).toEqual({ status: 'fulfilled', value })
		expect(
			await captureProduction(() => {
				throw undefined
			}),
		).toEqual({ status: 'rejected', reason: undefined })
		expect(await captureProduction(() => Promise.reject(value))).toEqual({
			status: 'rejected',
			reason: value,
		})
	})
})

describe('renderRetryValue', () => {
	it('falls back from JSON to text and preserves an unrenderable refusal', () => {
		expect(renderRetryValue({ ready: false })).toBe('{"ready":false}')
		expect(renderRetryValue(undefined)).toBe('undefined')
		expect(renderRetryValue(1n)).toBe('1')
		expect(renderRetryValue(Object.create(null))).toBe('{}')
		expect(
			renderRetryValue({
				toJSON() {
					throw undefined
				},
				toString() {
					throw undefined
				},
			}),
		).toBe('[unrenderable]')
	})
})

describe('feedChunks', () => {
	it('feeds ordered text chunks through a parser and flattens decoded records', () => {
		const parser = new TestLineParser()

		expect(feedChunks(parser, ['al', 'pha\n', '', 'be', 'ta\n'])).toStrictEqual(['alpha', 'beta'])
		expect(feedChunks(parser, [])).toStrictEqual([])
	})
})

describe('sliceChunks', () => {
	it('slices non-empty text evenly and returns one empty slice for empty text', () => {
		expect(sliceChunks('abcde', 2)).toStrictEqual(['ab', 'cd', 'e'])
		expect(sliceChunks('ab', 10)).toStrictEqual(['ab'])
		expect(sliceChunks('', 4)).toStrictEqual([''])
	})

	it('refuses non-positive or non-integer chunk sizes', () => {
		for (const invalid of [0, -2, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(() => sliceChunks('abc', invalid)).toThrow('Chunk size must be a positive integer')
		}
	})
})

describe('buildChunkSequences', () => {
	it('combines default or custom fixed-width slices with every single-cut two-way split', () => {
		expect(buildChunkSequences('ab', [1])).toStrictEqual([
			['a', 'b'],
			['', 'ab'],
			['a', 'b'],
			['ab', ''],
		])
		expect(buildChunkSequences('abcdef')).toHaveLength(14)
		expect(buildChunkSequences('')).toStrictEqual([[''], [''], [''], [''], [''], [''], ['', '']])
		expect(() => buildChunkSequences('ab', [0])).toThrow('Chunk size must be a positive integer')
	})
})

describe('partitionChunks', () => {
	it('partitions text deterministically into non-empty slices covering the full string', () => {
		const corpus = 'alpha:beta:gamma:'.repeat(250)
		const first = partitionChunks(corpus, seededRandom(7))
		const second = partitionChunks(corpus, seededRandom(7))

		expect(first).toStrictEqual(second)
		expect(first.every((chunk) => chunk.length > 0)).toBe(true)
		expect(first.join('')).toBe(corpus)
		expect(partitionChunks('', seededRandom(7))).toStrictEqual([])

		const clamped = partitionChunks('abcd', () => Number.NaN)
		expect(clamped).toStrictEqual(['a', 'b', 'c', 'd'])
		expect(partitionChunks('abcd', () => 99)).toStrictEqual(['abcd'])
	})
})
