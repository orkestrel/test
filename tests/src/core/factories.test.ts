import type { EventSourceInterface } from '@src/core'
import type { ScriptedEventMap } from '../../setup.js'
import {
	captureProduction,
	createHostileValues,
	createRecorder,
	createRecorders,
	createRefusingFetch,
	createResourceFactory,
	createSignal,
	createStreamingFetch,
	createTeardown,
	invokeUnchecked,
	requireValue,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import { createSignalListener, isSerializableRecord, ScriptedEventSource } from '../../setup.js'

describe('createHostileValues', () => {
	it('provides a negative control for every hostile member', () => {
		const values = createHostileValues()

		expect(() => JSON.stringify(values[0])).toThrow(/circular|cyclic/i)
		expect(() => Reflect.ownKeys(Object(values[1]))).toThrow(/revoked/i)
		expect(() => Reflect.get(Object(values[2]), 'value')).toThrow('Hostile property read')
		expect(() => Reflect.ownKeys(Object(values[3]))).toThrow('Hostile key enumeration')
		expect(() => Object.getPrototypeOf(values[4])).toThrow('Hostile prototype read')
		expect(() => Object(values[5]).hasOwnProperty('value')).toThrow(/hasOwnProperty/)
		expect(Array.isArray(values[6])).toBe(true)
		expect(() => Reflect.get(Object(values[6]), 0)).toThrow('Hostile array index read')
		expect(() => JSON.stringify(values[7])).toThrow(/circular|cyclic/i)
		expect(Object.keys(Object(values[8])).length).toBeLessThan(
			Reflect.get(Object(values[8]), 'length'),
		)
		expect(Object.keys(Object(values[9])).length).toBeLessThan(
			Reflect.ownKeys(Object(values[9])).length,
		)
		expect(() => Reflect.get(Object(values[10]), 'danger')).toThrow('Hostile named getter read')
	})

	it('returns a frozen array of fresh values', () => {
		const first = createHostileValues()
		const second = createHostileValues()

		expect(Object.isFrozen(first)).toBe(true)
		expect(Object.isFrozen(second)).toBe(true)
		for (const value of first) {
			expect(second.some((candidate) => Object.is(candidate, value))).toBe(false)
		}
	})

	it('supports a totality loop with index attribution', () => {
		expect(isSerializableRecord({ a: 1 })).toBe(true)

		for (const [index, value] of createHostileValues().entries()) {
			expect(() => {
				expect(isSerializableRecord(value), `hostile value ${index}`).toBe(false)
			}, `hostile value ${index}`).not.toThrow()
		}
	})
})

describe('createRecorder', () => {
	it('defaults to unknown argument tuples', () => {
		const recorder = createRecorder()
		recorder.handler('value', 1)

		expect(recorder.calls).toStrictEqual([['value', 1]])
	})

	it('records typed argument tuples in call order', () => {
		const recorder = createRecorder<readonly [string, number]>()
		expect(recorder.calls).toStrictEqual([])
		expect(recorder.count).toBe(0)

		recorder.handler('first', 1)
		recorder.handler('second', 2)

		expect(recorder.calls).toStrictEqual([
			['first', 1],
			['second', 2],
		])
		expect(recorder.count).toBe(2)
	})

	it('truncates the captured calls array and remains usable', () => {
		const recorder = createRecorder<readonly [string]>()
		const calls = recorder.calls
		recorder.handler('before')

		recorder.clear()

		expect(calls).toStrictEqual([])
		expect(recorder.calls).toBe(calls)
		expect(recorder.count).toBe(0)

		recorder.handler('after')
		expect(calls).toStrictEqual([['after']])
		expect(recorder.count).toBe(1)
	})
})

describe('createRecorders', () => {
	it('records each event argument tuple in delivery order', () => {
		const source = new ScriptedEventSource(createRecorder(), invokeUnchecked)
		const recorders = createRecorders<ScriptedEventMap, 'ready' | 'progress'>(source, [
			'ready',
			'progress',
		])

		source.emit('ready', ['alpha', 1])
		source.emit('progress', [2])
		source.emit('ready', ['omega', 3])

		expect(recorders.ready.calls).toStrictEqual([
			['alpha', 1],
			['omega', 3],
		])
		expect(recorders.progress.calls).toStrictEqual([[2]])
		const ready: readonly [name: string, step: number] = requireValue(recorders.ready.calls[0])
		const reversed: readonly [step: number, name: string] = [ready[1], ready[0]]
		// The exact binding proves the tuple type; the reversed value proves the assertion detects a swap.
		expect(ready).toStrictEqual(['alpha', 1])
		expect(ready).not.toStrictEqual(reversed)
	})

	it('installs duplicate event names and retains the last recorder', () => {
		const source = new ScriptedEventSource(createRecorder(), invokeUnchecked)
		const recorders = createRecorders<ScriptedEventMap, 'ready'>(source, ['ready', 'ready'])

		source.emit('ready', ['value', 1])

		expect(source.count).toBe(2)
		expect(recorders.ready.calls).toStrictEqual([['value', 1]])
	})

	it('infers exact tuples through an event-source interface', () => {
		const scripted = new ScriptedEventSource(createRecorder(), invokeUnchecked)
		const source: EventSourceInterface<ScriptedEventMap> = scripted
		const recorders = createRecorders(source, ['ready', 'progress'])

		scripted.emit('ready', ['value', 1])
		scripted.emit('progress', [2])

		const ready: readonly [name: string, step: number] = requireValue(recorders.ready.calls[0])
		const progress: readonly [step: number] = requireValue(recorders.progress.calls[0])
		expect(ready).toStrictEqual(['value', 1])
		expect(progress).toStrictEqual([2])
	})
})

describe('createSignal', () => {
	it('delivers in order with the listener receivers and one-shot cleanup already applied', () => {
		const instrument = createSignal()
		const lifetime = createSignal()
		const heard = createRecorder<readonly [receiver: unknown, count: number, scopes: number]>()
		instrument.signal.addEventListener(
			'abort',
			function (this: AbortSignal) {
				heard.handler(this, instrument.count, lifetime.count)
			},
			{ once: true, signal: lifetime.signal },
		)
		const listener = createSignalListener(heard, instrument, lifetime)
		instrument.signal.addEventListener('abort', listener, { once: true })
		instrument.controller.abort()
		expect(heard.calls[0]).toEqual([instrument.signal, 1, 0])
		expect(heard.calls[1]?.[0]).toBe(listener)
		expect(heard.calls[1]?.slice(1)).toEqual([0, 0])
		expect(heard.count).toBe(2)
		expect(instrument.count).toBe(0)
	})

	it('tracks listener addition and removal by original callback', () => {
		const fixture = createSignal()
		const recorder = createRecorder<readonly [event: Event]>()

		fixture.signal.addEventListener('abort', recorder.handler)
		expect(fixture.count).toBe(1)
		fixture.signal.removeEventListener('abort', recorder.handler)
		expect(fixture.count).toBe(0)

		fixture.controller.abort()
		expect(fixture.signal.aborted).toBe(true)
		expect(recorder.count).toBe(0)
	})

	it('removes a one-shot listener from the tally when it fires', () => {
		const fixture = createSignal()
		const recorder = createRecorder<readonly [event: Event]>()
		fixture.signal.addEventListener('abort', recorder.handler, {
			once: true,
		})

		fixture.controller.abort()

		expect(fixture.signal.aborted).toBe(true)
		expect(fixture.count).toBe(0)
		expect(recorder.count).toBe(1)
		fixture.signal.removeEventListener('abort', recorder.handler)
		expect(fixture.count).toBe(0)
	})

	it('removes a listener from the tally when its scoping signal aborts', () => {
		const instrument = createSignal()
		const lifetime = new AbortController()
		const recorder = createRecorder<readonly [event: Event]>()
		instrument.signal.addEventListener('abort', recorder.handler, {
			signal: lifetime.signal,
		})

		expect(instrument.count).toBe(1)
		lifetime.abort()
		expect(instrument.count).toBe(0)
		instrument.controller.abort()
		expect(recorder.count).toBe(0)
	})

	it('ignores a listener whose scoping signal is already aborted', () => {
		const instrument = createSignal()
		const lifetime = new AbortController()
		const recorder = createRecorder<readonly [event: Event]>()
		lifetime.abort()

		instrument.signal.addEventListener('abort', recorder.handler, {
			signal: lifetime.signal,
		})
		instrument.controller.abort()

		expect(instrument.count).toBe(0)
		expect(recorder.count).toBe(0)
	})

	it('detaches the scoping listener after removal by the original callback', () => {
		const instrument = createSignal()
		const lifetime = createSignal()
		const recorder = createRecorder<readonly [event: Event]>()

		instrument.signal.addEventListener('abort', recorder.handler, {
			signal: lifetime.signal,
		})
		expect(lifetime.count).toBe(1)

		instrument.signal.removeEventListener('abort', recorder.handler)

		expect(lifetime.count).toBe(0)
		lifetime.controller.abort()
		instrument.controller.abort()
		expect(recorder.count).toBe(0)
	})

	it('detaches the scoping listener after a one-shot delivery', () => {
		const instrument = createSignal()
		const lifetime = createSignal()
		const recorder = createRecorder<readonly [event: Event]>()

		instrument.signal.addEventListener('abort', recorder.handler, {
			once: true,
			signal: lifetime.signal,
		})
		expect(lifetime.count).toBe(1)

		instrument.controller.abort()

		expect(lifetime.count).toBe(0)
		expect(recorder.count).toBe(1)
		lifetime.controller.abort()
		expect(lifetime.count).toBe(0)
	})
})

describe('createResourceFactory', () => {
	it('creates increasing ids and records creation and destruction', () => {
		const factory = createResourceFactory()

		const first = factory.create()
		const next = factory.create()
		factory.destroy(next)
		factory.destroy(first)

		expect(next).toBeGreaterThan(first)
		expect(factory.created.calls).toStrictEqual([[first], [next]])
		expect(factory.destroyed.calls).toStrictEqual([[next], [first]])
	})
})

describe('createRefusingFetch', () => {
	it('rejects every request with an Error reading fetch failed', async () => {
		const refusing = createRefusingFetch()

		await expect(refusing.fetch('https://example.test/chat')).rejects.toStrictEqual(
			new Error('fetch failed'),
		)
		await expect(
			refusing.fetch('https://example.test/chat', { method: 'POST' }),
		).rejects.toStrictEqual(new Error('fetch failed'))
	})

	it('lists the signals of requests in call order', async () => {
		const refusing = createRefusingFetch()
		const first = new AbortController()
		const second = new AbortController()

		await expect(
			refusing.fetch('https://example.test/a', { signal: first.signal }),
		).rejects.toThrow('fetch failed')
		await expect(
			refusing.fetch('https://example.test/b', { signal: second.signal }),
		).rejects.toThrow('fetch failed')

		expect(refusing.signals).toHaveLength(2)
		expect(refusing.signals[0]).toBe(first.signal)
		expect(refusing.signals[1]).toBe(second.signal)
	})

	it('lists a request that follows an earlier read of the signals', async () => {
		const refusing = createRefusingFetch()
		const controller = new AbortController()

		expect(refusing.signals).toStrictEqual([])
		await expect(
			refusing.fetch('https://example.test/a', { signal: controller.signal }),
		).rejects.toThrow('fetch failed')

		expect(refusing.signals).toHaveLength(1)
		expect(refusing.signals[0]).toBe(controller.signal)
	})

	it('records nothing for a request whose init signal is absent or null', async () => {
		const refusing = createRefusingFetch()

		await expect(refusing.fetch('https://example.test/a')).rejects.toThrow('fetch failed')
		await expect(refusing.fetch('https://example.test/a', {})).rejects.toThrow('fetch failed')
		await expect(refusing.fetch('https://example.test/a', { signal: null })).rejects.toThrow(
			'fetch failed',
		)

		expect(refusing.signals).toStrictEqual([])
	})

	it('records and refuses a request whose signal has already aborted', async () => {
		const refusing = createRefusingFetch()
		const controller = new AbortController()
		controller.abort()

		await expect(
			refusing.fetch('https://example.test/a', { signal: controller.signal }),
		).rejects.toStrictEqual(new Error('fetch failed'))

		expect(refusing.signals).toHaveLength(1)
		expect(refusing.signals[0]?.aborted).toBe(true)
	})

	it('records nothing for a signal carried only by a Request input', async () => {
		const refusing = createRefusingFetch()
		const controller = new AbortController()
		const request = new Request('https://example.test/a', { signal: controller.signal })

		await expect(refusing.fetch(request)).rejects.toThrow('fetch failed')

		expect(refusing.signals).toStrictEqual([])
	})

	it('records the signal when the fetch function is read off the double', async () => {
		const refusing = createRefusingFetch()
		const { fetch: detached } = refusing
		const controller = new AbortController()

		await expect(detached('https://example.test/a', { signal: controller.signal })).rejects.toThrow(
			'fetch failed',
		)

		expect(refusing.signals).toHaveLength(1)
		expect(refusing.signals[0]).toBe(controller.signal)
	})

	it('keeps the signals of two doubles apart', async () => {
		const first = createRefusingFetch()
		const second = createRefusingFetch()
		const controller = new AbortController()

		await expect(
			first.fetch('https://example.test/a', { signal: controller.signal }),
		).rejects.toThrow('fetch failed')

		expect(first.signals).toHaveLength(1)
		expect(second.signals).toStrictEqual([])
	})
})

describe('createStreamingFetch', () => {
	it('delivers each chunk as its own read in order and then closes the body', async () => {
		const fetcher = createStreamingFetch(['{"a":1}\n', '{"b":', '2}\n'])
		const response = await fetcher('https://example.test/chat')
		const reader = requireValue(response.body).getReader()
		const decoder = new TextDecoder()

		const first = await reader.read()
		const second = await reader.read()
		const third = await reader.read()
		const end = await reader.read()

		expect(decoder.decode(first.value)).toBe('{"a":1}\n')
		expect(decoder.decode(second.value)).toBe('{"b":')
		expect(decoder.decode(third.value)).toBe('2}\n')
		expect(end.done).toBe(true)
	})

	it('encodes multi-byte text as UTF-8 bytes', async () => {
		const fetcher = createStreamingFetch(['é\n'])
		const response = await fetcher('https://example.test/chat')
		const reader = requireValue(response.body).getReader()

		const read = await reader.read()

		expect(read.value).toStrictEqual(new Uint8Array([0xc3, 0xa9, 0x0a]))
	})

	it('answers with a 200 response that names the NDJSON media type', async () => {
		const response = await createStreamingFetch(['{}\n'])('https://example.test/chat')

		expect(response.status).toBe(200)
		expect(response.ok).toBe(true)
		expect(response.headers.get('content-type')).toBe('application/x-ndjson')
	})

	it('closes an empty body when no chunk is supplied', async () => {
		const response = await createStreamingFetch([])('https://example.test/chat')
		const reader = requireValue(response.body).getReader()

		const end = await reader.read()

		expect(end.done).toBe(true)
	})

	it('builds a fresh response for every request', async () => {
		const fetcher = createStreamingFetch(['{}\n'])

		const first = await fetcher('https://example.test/a')
		const second = await fetcher('https://example.test/b')

		expect(second).not.toBe(first)
		await expect(first.text()).resolves.toBe('{}\n')
		await expect(second.text()).resolves.toBe('{}\n')
	})

	it('ignores the request target and init, an aborted signal included', async () => {
		const controller = new AbortController()
		controller.abort()

		const response = await createStreamingFetch(['{}\n'])('https://example.test/other', {
			method: 'DELETE',
			signal: controller.signal,
		})

		await expect(response.text()).resolves.toBe('{}\n')
	})
})

describe('createTeardown', () => {
	it('runs every handler newest-first', async () => {
		const teardown = createTeardown()
		const order: string[] = []
		teardown.add(() => {
			order.push('first')
		})
		teardown.add(async () => {
			await Promise.resolve()
			order.push('second')
		})
		teardown.add(() => {
			order.push('third')
		})

		await teardown.destroy()

		expect(order).toStrictEqual(['third', 'second', 'first'])
	})

	it('continues after a synchronous throw and rethrows it by identity', async () => {
		const teardown = createTeardown()
		const sentinel = new Error('sentinel')
		const order: string[] = []
		teardown.add(() => {
			order.push('oldest')
		})
		teardown.add(() => {
			order.push('throw')
			throw sentinel
		})
		teardown.add(() => {
			order.push('newest')
		})

		const outcome = await captureProduction(() => teardown.destroy())
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(caught).toBe(sentinel)
		expect(order).toStrictEqual(['newest', 'throw', 'oldest'])
	})

	it('continues after an asynchronous rejection and rethrows it by identity', async () => {
		const teardown = createTeardown()
		const sentinel = new Error('sentinel')
		const order: string[] = []
		teardown.add(() => {
			order.push('oldest')
		})
		teardown.add(async () => {
			order.push('reject')
			await Promise.reject(sentinel)
		})
		teardown.add(() => {
			order.push('newest')
		})

		const outcome = await captureProduction(() => teardown.destroy())
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(caught).toBe(sentinel)
		expect(order).toStrictEqual(['newest', 'reject', 'oldest'])
	})

	it('aggregates synchronous and asynchronous failures in run order after every handler runs', async () => {
		const teardown = createTeardown()
		const synchronous = new Error('synchronous')
		const asynchronous = new Error('asynchronous')
		const order: string[] = []
		teardown.add(() => {
			order.push('oldest')
		})
		teardown.add(() => {
			order.push('synchronous')
			throw synchronous
		})
		teardown.add(async () => {
			order.push('asynchronous')
			await Promise.reject(asynchronous)
		})
		teardown.add(() => {
			order.push('newest')
		})

		const outcome = await captureProduction(() => teardown.destroy())
		const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

		expect(caught).toBeInstanceOf(AggregateError)
		if (!(caught instanceof AggregateError)) throw new Error('Expected an AggregateError')
		expect(caught.errors).toStrictEqual([asynchronous, synchronous])
		expect(order).toStrictEqual(['newest', 'asynchronous', 'synchronous', 'oldest'])
	})

	it('leaves handlers added during destruction for the next call', async () => {
		const teardown = createTeardown()
		const order: string[] = []
		teardown.add(() => {
			order.push('oldest')
		})
		teardown.add(() => {
			order.push('adding')
			teardown.add(() => {
				order.push('added')
			})
		})

		await teardown.destroy()
		expect(order).toStrictEqual(['adding', 'oldest'])
		expect(teardown.count).toBe(1)

		await teardown.destroy()
		expect(order).toStrictEqual(['adding', 'oldest', 'added'])
		expect(teardown.count).toBe(0)
	})

	it('tracks additions and resets the count before handlers run', async () => {
		const teardown = createTeardown()
		const counts: number[] = []
		expect(teardown.count).toBe(0)

		teardown.add(() => {
			counts.push(teardown.count)
		})
		expect(teardown.count).toBe(1)
		teardown.add(() => {
			counts.push(teardown.count)
		})
		expect(teardown.count).toBe(2)

		await teardown.destroy()

		expect(counts).toStrictEqual([0, 0])
		expect(teardown.count).toBe(0)
	})

	it('remains idle when destroyed empty or destroyed again', async () => {
		const teardown = createTeardown()
		await expect(teardown.destroy()).resolves.toBeUndefined()

		const calls = createRecorder()
		teardown.add(calls.handler)
		await teardown.destroy()
		await expect(teardown.destroy()).resolves.toBeUndefined()

		expect(calls.count).toBe(1)
		expect(calls.calls).toStrictEqual([[]])
		expect(teardown.count).toBe(0)
	})
})
