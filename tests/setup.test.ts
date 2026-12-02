import type { GuideScan } from './setup.js'
import { isRecord } from '@orkestrel/contract'
import { createRecorder, createSignal, invokeUnchecked } from '@src/core'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
	actOnDisclosure,
	advanceGuideScan,
	arrangeDisclosure,
	assertDisclosure,
	buildDisclosure,
	buildMarker,
	carriesMarker,
	createAsyncSource,
	createEventListener,
	createSignalListener,
	createStreamSource,
	Disclosure,
	ignoreEvent,
	isSerializableRecord,
	JOURNAL_EVENTS,
	JOURNAL_PHASES,
	normalizeComments,
	parseSchema,
	PORTFOLIO_DOORS,
	PORTFOLIO_SLOTS,
	readFixtureValue,
	renderKeys,
	rewriteWindowsAbsolutePath,
	ROUTED_FENCES,
	ScriptedEventSource,
	ScriptedLoader,
	serializeSchema,
	STORAGE_OPERATIONS,
	STORAGE_QUOTAS,
	TestCounter,
	TestLineParser,
	TestValue,
} from './setup.js'

describe('test fixture state', () => {
	it('counts deliveries and exposes the latest asynchronous fixture value', () => {
		const counter = new TestCounter()
		expect(counter.count).toBe(0)
		expect(counter.increment()).toBe(1)
		expect(counter.increment()).toBe(2)
		expect(counter.count).toBe(2)
		const value = new TestValue<string | undefined>('before')
		expect(value.value).toBe('before')
		value.value = undefined
		expect(value.value).toBeUndefined()
	})
})

describe('createAsyncSource', () => {
	it('yields each given value in order, then completes', async () => {
		const collected: number[] = []
		for await (const value of createAsyncSource([1, 2, 3])) collected.push(value)
		expect(collected).toStrictEqual([1, 2, 3])
	})

	it('yields nothing for an empty source', async () => {
		const collected: number[] = []
		for await (const value of createAsyncSource([])) collected.push(value)
		expect(collected).toStrictEqual([])
	})
})

describe('createStreamSource', () => {
	it('enqueues each given value in order, then closes', async () => {
		const reader = createStreamSource(['a', 'b', 'c']).getReader()
		expect([await reader.read(), await reader.read(), await reader.read()]).toStrictEqual([
			{ done: false, value: 'a' },
			{ done: false, value: 'b' },
			{ done: false, value: 'c' },
		])

		// The control: a stream that never closes never reports `done`.
		// Read once more to confirm the close persists.
		expect(await reader.read()).toStrictEqual({ done: true, value: undefined })
	})
})

describe('rewriteWindowsAbsolutePath', () => {
	it('rewrites a drive-letter path to forward slashes', () => {
		expect(rewriteWindowsAbsolutePath('C:\\Users\\dev\\project')).toBe('C:/Users/dev/project')
	})

	it('rewrites a UNC path to forward slashes', () => {
		expect(rewriteWindowsAbsolutePath('\\\\server\\share\\file.txt')).toBe(
			'//server/share/file.txt',
		)
	})

	it('leaves a POSIX path carrying a literal backslash unchanged', () => {
		// A backslash is a legal character in a POSIX filename, so a path that merely contains
		// one — and carries neither a drive-letter nor a UNC head — must not be rewritten.
		expect(rewriteWindowsAbsolutePath('/home/dev/weird\\name')).toBe('/home/dev/weird\\name')
	})

	it('leaves an already-forward-slashed path unchanged', () => {
		expect(rewriteWindowsAbsolutePath('/home/dev/project')).toBe('/home/dev/project')
	})
})

describe('isSerializableRecord', () => {
	it('accepts a plain object JSON can serialize', () => {
		expect(isSerializableRecord({ a: 1, b: 'two' })).toBe(true)
	})

	it('refuses an array', () => {
		expect(isSerializableRecord([1, 2, 3])).toBe(false)
	})

	it('refuses null', () => {
		expect(isSerializableRecord(null)).toBe(false)
	})

	it('refuses a primitive', () => {
		expect(isSerializableRecord('text')).toBe(false)
	})

	it('refuses an instance carrying a non-default prototype', () => {
		expect(isSerializableRecord(new Date())).toBe(false)
	})

	it('refuses a record JSON.stringify cannot serialize', () => {
		const cyclic: Record<string, unknown> = {}
		cyclic.self = cyclic
		expect(isSerializableRecord(cyclic)).toBe(false)
	})
})

describe('ROUTED_FENCES', () => {
	it('is frozen and non-empty', () => {
		expect(Object.isFrozen(ROUTED_FENCES)).toBe(true)
		expect(Object.keys(ROUTED_FENCES).length).toBeGreaterThan(0)
	})

	it('keys every heading with a non-empty string and no duplicate value key', () => {
		for (const heading of Object.keys(ROUTED_FENCES)) {
			expect(heading.length).toBeGreaterThan(0)
		}
		// Object keys are unique by construction; the check that matters is that no heading
		// resolves to an empty or whitespace-only carrier path.
		for (const path of Object.values(ROUTED_FENCES)) {
			expect(path.trim().length).toBeGreaterThan(0)
		}
	})

	it('routes every heading to a test file the totality guard in tests/guides.test.ts can load', () => {
		// The guard reads each routed value as a key into its own collected-files map and fails
		// loudly when that key is missing, so membership here is real filesystem existence rather
		// than a shape the guard never checks. This proof stops short of the guard's own
		// guide-consistency assertions — that every routed heading actually carries the marker
		// line, and that discovered headings equal transcribed-plus-routed — which
		// tests/guides.test.ts already proves.
		for (const path of Object.values(ROUTED_FENCES)) {
			expect(path.startsWith('tests/')).toBe(true)
			expect(path.endsWith('.test.ts')).toBe(true)
			expect(existsSync(join(process.cwd(), path))).toBe(true)
		}
	})
})

describe('scripted event sources', () => {
	it('records subscriptions and invokes matching ScriptedLoader handlers', () => {
		const listeners = createRecorder<readonly ['read' | 'fail', unknown]>()
		const handled = createRecorder<readonly [string]>()
		const loader = new ScriptedLoader(listeners, invokeUnchecked)
		loader.on('read', (path) => {
			handled.handler(path)
		})
		loader.emit('read', ['/tmp/a.txt'])
		loader.emit('fail', ['denied', false])
		expect(listeners.count).toBe(1)
		expect(handled.calls).toStrictEqual([['/tmp/a.txt']])
	})

	it('tracks subscription counts and dispatches ScriptedEventSource events', () => {
		const subscriptions = createRecorder<readonly ['progress' | 'ready', unknown]>()
		const seen = createRecorder<readonly [string, number]>()
		const source = new ScriptedEventSource(subscriptions, invokeUnchecked)
		expect(source.count).toBe(0)
		source.on('ready', (name, step) => {
			seen.handler(name, step)
		})
		expect(source.count).toBe(1)
		source.emit('progress', [1])
		source.emit('ready', ['worker', 2])
		expect(seen.calls).toStrictEqual([['worker', 2]])
	})
})

describe('guide markers and schema helpers', () => {
	it('builds marker comments and detects only trimmed marker lines', () => {
		const marker = buildMarker('Patterns', 'Wait cleanly')
		expect(marker).toBe('// guides/test.md → Patterns → "Wait cleanly"')
		expect(carriesMarker(`  ${marker}\nit('runs', () => {})`, marker)).toBe(true)
		expect(carriesMarker(`// mentions ${marker} inline`, marker)).toBe(false)
	})

	it('strips leading line comment markers, collapses whitespace, and renders key lists', () => {
		expect(normalizeComments('// one\n//   two  \nthree')).toBe('onetwothree')
		expect(renderKeys(['alpha', 'beta'])).toBe("['alpha', 'beta']")
	})

	it('serializes and validates Schema objects cleanly while refusing invalid values', () => {
		const raw = serializeSchema({ name: 'User', fields: ['role', 'id'] })
		expect(raw).toStrictEqual({ name: 'User', fields: ['id', 'role'] })
		expect(parseSchema(raw, isRecord)).toStrictEqual({ name: 'User', fields: ['id', 'role'] })
		expect(parseSchema({ name: 42, fields: [] }, isRecord)).toBeUndefined()
		expect(parseSchema({ name: 'Bad', fields: [1] }, isRecord)).toBeUndefined()
		expect(parseSchema('not-an-object', isRecord)).toBeUndefined()
	})

	it('tracks markdown section headings and fenced headings with advanceGuideScan', () => {
		const lines = [
			'## Section A',
			'### First Example',
			'```ts',
			'const x = 1',
			'```',
			'#### Ignored Subheading',
		]
		const scan = lines.reduce<GuideScan>(advanceGuideScan, {
			section: '',
			heading: undefined,
			open: undefined,
			markers: [],
		})
		expect(scan).toStrictEqual({
			section: 'Section A',
			heading: 'First Example',
			open: undefined,
			markers: [['First Example', '// guides/test.md → Section A → "First Example"']],
		})
	})
})

describe('signal and disclosure helpers', () => {
	it('observes receiver identity and listener counts via createSignalListener', () => {
		const heard = createRecorder<readonly [unknown, number, number]>()
		const instrument = createSignal()
		const lifetime = createSignal()
		const listener = createSignalListener(heard, instrument, lifetime)
		listener.handleEvent(new Event('abort'))
		expect(heard.calls).toStrictEqual([[listener, 0, 0]])
	})

	it('drives Disclosure state directly and through arrange/act/assert helpers', async () => {
		const trail = createRecorder<readonly [string, string]>()
		const verify = createRecorder<readonly [string, string]>()
		const context = buildDisclosure(trail, () => Promise.resolve(), verify.handler)
		expect(new Disclosure().state).toBe('closed')
		arrangeDisclosure(context, 'open')
		expect(context.disclosure.state).toBe('open')
		await actOnDisclosure(context, 'hide')
		assertDisclosure(context, 'closed')
		await actOnDisclosure(context, 'show')
		assertDisclosure(context, 'open')
		expect(verify.calls).toStrictEqual([
			['closed', 'closed'],
			['open', 'open'],
		])
		expect(trail.calls).toStrictEqual([
			['arrange', 'open'],
			['act', 'hide'],
			['assert', 'closed'],
			['act', 'show'],
			['assert', 'open'],
		])
	})

	it('provides the fixed fixture value and no-op EventListenerObject', () => {
		expect(readFixtureValue()).toBe('value')
		expect(ignoreEvent()).toBeUndefined()
		const listener = createEventListener()
		expect(() => listener.handleEvent(new Event('click'))).not.toThrow()
		const parser = new TestLineParser()
		expect(parser.parse('al')).toStrictEqual([])
		expect(parser.parse('pha\n\nbe')).toStrictEqual(['alpha'])
		expect(parser.parse('ta\n')).toStrictEqual(['beta'])
	})
})

describe('browser verification catalogs', () => {
	it('freezes Journal, Portfolio, and WebStorage matrix verification catalogs', () => {
		expect(Object.isFrozen(JOURNAL_PHASES)).toBe(true)
		expect(Object.isFrozen(JOURNAL_EVENTS)).toBe(true)
		expect(Object.isFrozen(PORTFOLIO_SLOTS)).toBe(true)
		expect(Object.isFrozen(PORTFOLIO_DOORS)).toBe(true)
		expect(Object.isFrozen(STORAGE_OPERATIONS)).toBe(true)
		expect(Object.isFrozen(STORAGE_QUOTAS)).toBe(true)
		expect(JOURNAL_PHASES).toStrictEqual(['idle', 'active'])
		expect(JOURNAL_EVENTS).toStrictEqual(['start', 'record', 'stop'])
		expect(PORTFOLIO_SLOTS).toStrictEqual(['unregistered', 'ready', 'pending', 'observed'])
		expect(PORTFOLIO_DOORS).toStrictEqual(['place', 'view'])
		expect(STORAGE_OPERATIONS).toStrictEqual([
			'length',
			'getItem',
			'key',
			'setItem',
			'removeItem',
			'clear',
			'permit',
		])
		expect(STORAGE_QUOTAS).toStrictEqual(['unbounded', 'available', 'exhausted'])
	})
})
