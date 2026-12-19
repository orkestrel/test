// The consumer-side guides-parity drop-in: runs `@orkestrel/guide`'s checks against
// this repo's own `guides/README.md` manifest. The constants this file reads are this
// package's own, as is the executed section that closes the file. Node runs this file
// with type stripping and no bundler, where `@orkestrel/test/server` names the build, so
// Vite loads the inventory reader from source and the setup module loads in the callback.

import type { Duplex } from 'node:stream'
import type * as Server from '@orkestrel/test/server'
import type { ChildHandle } from '@src/server'
import type { GuideScan, LoaderEvents, Schema, JSONCopyFixture } from './setup.js'
import { GuideCommand } from '@orkestrel/guide/server'
import { seededRandom } from '@orkestrel/contract'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire, registerHooks } from 'node:module'
import { join } from 'node:path'
import { createVitest } from 'vitest/node'
import tsconfig from '../tsconfig.json' with { type: 'json' }

/** The fence language whose blocks count as worked examples. */
const EXAMPLE_LANGUAGE = 'ts'
/** The one guide this package sources, whose tagline the README pitch equals. */
const GUIDE_SPEC = 'guides/test.md'

function isInventoryReader(value: unknown): value is typeof Server.readInventory {
	return typeof value === 'function'
}

function loadInventoryReader(): typeof Server.readInventory {
	const aliases = new Map(
		Object.entries(tsconfig.compilerOptions.paths).flatMap(([key, values]) =>
			values
				.slice(0, 1)
				.map((path): [string, string] => [key, new URL(`../${path}`, import.meta.url).href]),
		),
	)
	const hook = registerHooks({
		resolve(specifier, context, nextResolve) {
			const mapped = aliases.get(specifier)
			if (mapped !== undefined) return { shortCircuit: true, url: mapped }
			if (specifier.endsWith('.js') && context.parentURL?.startsWith('file:') === true) {
				const candidate = new URL(specifier.replace(/\.js$/u, '.ts'), context.parentURL)
				if (existsSync(candidate)) return { shortCircuit: true, url: candidate.href }
			}
			return nextResolve(specifier, context)
		},
	})
	try {
		const loaded: unknown = createRequire(import.meta.url)('../src/server/index.ts')
		if (
			typeof loaded !== 'object' ||
			loaded === null ||
			!('readInventory' in loaded) ||
			!isInventoryReader(loaded.readInventory)
		) {
			throw new Error('Failed to load readInventory from @orkestrel/test/server')
		}
		return loaded.readInventory
	} finally {
		hook.deregister()
	}
}

const reader = loadInventoryReader()

await new GuideCommand({
	root: new URL('../', import.meta.url),
	patterns: ['src/**/*.ts', 'tests/**/*.ts', 'guides/*.md', '*.md'],
	modules: {
		'@orkestrel/test': 'src/core',
		'@orkestrel/test/server': 'src/server',
		'@orkestrel/test/browser': 'src/browser',
	},
	languages: ['bash', 'ts'],
	language: EXAMPLE_LANGUAGE,
	reader,
	runner: createVitest,
}).execute(async ({ files, report, rows }) => {
	const { computeSymbolKey, findMissing, findMissingSymbols } = await import('@orkestrel/guide')
	const {
		appendMatrixConflict,
		buildChunkSequences,
		buildRefusal,
		buildMatrixSubjects,
		captureError,
		collect,
		collectMatrixOwed,
		collectMatrixValues,
		collectStream,
		createHostileValues,
		createRecorder,
		createRecorders,
		createResourceFactory,
		createSignal,
		createTeardown,
		describeTLAFinding,
		dropMatrixRow,
		extractTLACitations,
		feedChunks,
		filterMatrixRows,
		findMatrixWitness,
		flattenHeaders,
		invokeUnchecked,
		parseMatrix,
		partitionChunks,
		readProperty,
		renderMatrixFindings,
		renderMatrixOwed,
		renderTLAFindings,
		replaceMatrixOutcome,
		replaceMatrixRow,
		replaceMatrixWhy,
		requireValue,
		resolveMatrix,
		resolveRoot,
		retryUntil,
		roundTripJSON,
		scanMatrix,
		scanMatrixCases,
		scanMatrixIdle,
		scanMatrixReason,
		scanMatrixSilent,
		scanMatrixSpoken,
		scanMatrixTransitions,
		scanMatrixUnlisted,
		scanTLASource,
		sliceChunks,
		STATECHART_ATTRIBUTES,
		STATECHART_STATUSES,
		traceMatrix,
		waitForAbort,
		waitForCondition,
		waitForEvent,
		waitForText,
	} = await import('@src/core')
	const {
		computeHostBusy,
		createCookieJar,
		createLoopback,
		createScratch,
		destroyScratch,
		executeNodeProbe,
		executeNodeScript,
		listMatrices,
		listTLASpecs,
		readHostLoad,
		readInventory,
		readMatrices,
		readMatrix,
		readTLASpec,
		requestUpgrade,
		resolveContained,
		scanTLA,
		scanTLACitations,
		supportsDirectoryLinks,
		supportsFileLinks,
		terminateChild,
		terminatePid,
	} = await import('@src/server')
	const {
		advanceGuideScan,
		carriesMarker,
		createAsyncSource,
		createStreamSource,
		INTERNAL,
		isSerializableRecord,
		normalizeComments,
		parseSchema,
		renderKeys,
		ROUTED_FENCES,
		ScriptedLoader,
		serializeSchema,
		TestCounter,
		TestLineParser,
		TestValue,
	} = await import('./setup.js')
	const { afterEach, describe, expect, it } = await import('vitest')

	it('lists the package guide', () => {
		expect(report.input).toEqual([])
		expect(rows.length).toBeGreaterThan(0)
		expect(rows.map((row) => row.entry.spec)).toContain(GUIDE_SPEC)
	})

	// The example half of the equality case is silent over an empty population: with no
	// paired title `findDrift` compares nothing and the case passes on the summaries alone.
	// This pins the population this repository's guide contributes, so removing
	// every `@example` title reddens the suite instead of quietly retiring the gate.
	it('pairs a titled example across the guide and the source', () => {
		expect(report.examples.titles.filter((finding) => finding.spec === GUIDE_SPEC)).toEqual([])
	})

	// The README pitch must equal the guide tagline. `README.md` is outside the concept index,
	// so the shared command reads and compares it through the package manifest.
	it('opens the README with the guide tagline', () => {
		expect(report.pitch).toEqual([])
	})

	// T3-C9. A presence guard, not a behavioural one: the dependency reach itself is proved by the
	// browser barrel case in `tests/src/browser/helpers.test.ts` and by the scoped typechecks, and
	// this asserts only that the README says what Contract rule 13 says. The README is what a
	// consumer receives — `package.json` ships `dist/src` and this file and no guide — so a sentence
	// that went stale here is the one nobody reads the correction of.
	it('names the browser environment imports in the README as the contract names them', () => {
		// Whitespace runs collapse first, because where a sentence wraps is the file's own decision
		// rather than part of the claim.
		const readme = requireValue(files['README.md'], 'Missing README: README.md').replaceAll(
			/\s+/gu,
			' ',
		)

		expect(readme).toContain(
			"imports `vitest/browser`, DOM globals, this package's own core, and the" +
				' `@orkestrel/contract` guards it narrows with',
		)
		expect(readme).toContain(
			'runtime-depends on `@orkestrel/contract` for the outcome type `retryUntil` reads' +
				' internally and for the guards every environment narrows with',
		)
		expect(readme).not.toContain('DOM globals and nothing else')
	})

	describe.for(rows.map((row) => [row.entry.concept, row] as const))(
		'%s',
		([, { entry, guide, source }]) => {
			it('uses only listed fence languages', () => {
				expect(report.fences.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('extracts a non-empty documented surface', () => {
				expect(guide.surface().length).toBeGreaterThan(0)
			})
			it('re-exports every direct declaration that is not named internal', () => {
				const stranded = findMissingSymbols(source.exports(), source.surface())
				expect(stranded.filter((key) => !INTERNAL.includes(key))).toEqual([])
			})
			it('names no symbol internal that the barrel already exports', () => {
				const stranded = findMissingSymbols(source.exports(), source.surface())
				expect(INTERNAL.filter((key) => !stranded.includes(key))).toEqual([])
			})
			it('re-exports only direct declarations', () => {
				expect(findMissingSymbols(source.surface(), source.exports())).toEqual([])
			})
			it('documents every barrel export', () => {
				expect(findMissingSymbols(source.surface(), guide.surface())).toEqual([])
			})
			it('documents only barrel exports', () => {
				expect(findMissingSymbols(guide.surface(), source.surface())).toEqual([])
			})

			it('exposes no hidden module-scope declarations', () => {
				expect(source.hidden().map(computeSymbolKey)).toEqual([])
			})

			it('documents populated method groups', () => {
				expect(guide.methods().filter((group) => group.methods.length === 0)).toEqual([])
			})

			it('keeps behavioral interfaces and implementing classes in parity', () => {
				expect(report.methods.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('documents every declaration the source exports', () => {
				expect(report.declarations.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			// The equality gate compares each `Summary` cell and titled fence with its source.
			// Converge through the native entry; never weaken this assertion. Select source
			// authority with `--to guide`, or guide authority with `--to source`.
			it('keeps every compared summary and example equal to its source', () => {
				expect(report.drift.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('documents an example for every Surface function', () => {
				expect(report.examples.functions.filter((finding) => finding.spec === entry.spec)).toEqual(
					[],
				)
			})

			it('documents an example for every method', () => {
				expect(report.examples.methods.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('imports only real exports in every ```ts fence', () => {
				expect(report.imports.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('resolves every relative link', () => {
				expect(report.links.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})
			it('links only to test files that exist', () => {
				expect(report.tests.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})
		},
	)

	// Parity proves a documented name exists; it never proves a sentence about behaviour is true. Each
	// case that follows runs one guide fence and asserts the values that fence's own comments claim, so
	// a fence that goes stale reddens here instead of shipping.
	//
	// Placement rule: a fence's carrier lives in the project that can run it. A browser carrier lives
	// in `tests/src/browser/`, and each one there names the project it was routed out of. A
	// real-registry carrier lives in the project that owns that subject. Every other carrier lives
	// here, where the guides project runs in Node with the browser disabled. A carrier opens with its
	// `guides/test.md → <section> → "<heading>"` line, and the first case that follows reads that line
	// in this file and in each routed-away carrier so no fence can be added or moved unnoticed.
	describe('guide fences', () => {
		// A presence check over a named few passes while the guide grows past them, so the population is
		// discovered from the guide instead: every `###` heading with a fence under it. That population
		// must equal the headings transcribed here plus the headings routed away in `ROUTED_FENCES`, and
		// no heading may be in both. A fence-bearing heading nobody carries fails by name, an entry
		// naming a heading the guide does not carry a fence under fails by name, and a carrier that lost
		// its marker line fails on that file.
		it('carries every fence-bearing guide heading in exactly one place', () => {
			const text = requireValue(files['guides/test.md'], 'Missing guide: guides/test.md')

			const scan = text.split(/\r\n|\n/).reduce<GuideScan>(advanceGuideScan, {
				section: '',
				heading: undefined,
				open: undefined,
				markers: [],
			})
			const markers = new Map(scan.markers)

			const discovered = [...markers.keys()]
			const routed = Object.keys(ROUTED_FENCES)
			const carrier = requireValue(
				files['tests/guides.test.ts'],
				'Missing carrier: tests/guides.test.ts',
			)
			const transcribed = discovered.filter((name) =>
				carriesMarker(carrier, requireValue(markers.get(name))),
			)

			expect(discovered.length).toBeGreaterThan(0)
			expect(findMissing(routed, discovered)).toEqual([])
			expect(transcribed.filter((name) => routed.includes(name))).toEqual([])
			expect(findMissing(discovered, [...transcribed, ...routed])).toEqual([])
			expect(findMissing([...transcribed, ...routed], discovered)).toEqual([])

			const unmarked = Object.entries(ROUTED_FENCES).filter(
				([name, path]) =>
					!carriesMarker(
						requireValue(files[path], `Missing routed carrier: ${path}`),
						requireValue(markers.get(name)),
					),
			)
			expect(unmarked).toEqual([])
		})

		// guides/test.md → Patterns → "Record calls without a spy".
		it('truncates a captured calls array in place and stays usable', () => {
			const recorder = createRecorder<[id: string, size: number]>()
			recorder.handler('a', 1)
			recorder.handler('b', 2)
			expect(recorder.count).toBe(2)
			expect(recorder.calls).toStrictEqual([
				['a', 1],
				['b', 2],
			])

			const captured = recorder.calls
			recorder.clear()
			expect(recorder.count).toBe(0)
			expect(captured.length).toBe(0)
			recorder.handler('c', 3)
			expect(recorder.count).toBe(1)
		})

		// guides/test.md → Patterns → "Record an emitter's events".
		it('keys one recorder per named event and records each delivery in order', () => {
			const loader = new ScriptedLoader(
				createRecorder<readonly [event: keyof LoaderEvents, handler: unknown]>(),
				invokeUnchecked,
			)
			const recorders = createRecorders<LoaderEvents, 'read' | 'fail'>(loader, ['read', 'fail'])

			loader.emit('read', ['src/index.ts'])
			loader.emit('read', ['src/types.ts'])
			loader.emit('fail', ['locked', true])

			expect(recorders.read.count).toBe(2)
			expect(recorders.read.calls).toStrictEqual([['src/index.ts'], ['src/types.ts']])
			expect(recorders.fail.calls).toStrictEqual([['locked', true]])
		})

		// guides/test.md → Patterns → "Count the listeners on a signal".
		it('counts the live abort registrations and drops each one at its own exit', async () => {
			const instrument = createSignal()
			expect(instrument.count).toBe(0)

			const heard = createRecorder<[event: Event]>()
			instrument.signal.addEventListener('abort', heard.handler)
			expect(instrument.count).toBe(1)
			instrument.signal.addEventListener('abort', heard.handler)
			expect(instrument.count).toBe(1)

			const parked = waitForAbort(instrument.signal)
			expect(instrument.count).toBe(2)

			const scoped = createRecorder<[event: Event]>()
			const lifetime = new AbortController()
			instrument.signal.addEventListener('abort', scoped.handler, { signal: lifetime.signal })
			expect(instrument.count).toBe(3)

			lifetime.abort()
			expect(instrument.count).toBe(2)

			instrument.controller.abort()
			await parked
			expect(instrument.count).toBe(1)
			expect(heard.count).toBe(1)
			expect(scoped.count).toBe(0)

			instrument.signal.removeEventListener('abort', heard.handler)
			expect(instrument.count).toBe(0)
		})

		// guides/test.md → Patterns → "Number the resources a fixture allocates".
		it('numbers each allocation and records the ids created and destroyed', () => {
			const resources = createResourceFactory()

			const first = resources.create()
			const second = resources.create()
			expect(first).toBe(1)
			expect(second).toBe(2)
			resources.destroy(first)

			expect(resources.created.calls).toStrictEqual([[1], [2]])
			expect(resources.destroyed.calls).toStrictEqual([[1]])
			expect(resources.created.count - resources.destroyed.count).toBe(1)
		})

		// guides/test.md → Patterns → "Capture a throw, then assert on it".
		it('captures a real throw and answers undefined for both a return and a thrown undefined', () => {
			const thrown = captureError(() => JSON.parse('{'))
			expect(thrown).toBeInstanceOf(SyntaxError)

			expect(captureError(() => 'fine')).toBeUndefined()
			expect(
				captureError(() => {
					throw undefined
				}),
			).toBeUndefined()
		})

		// guides/test.md → Patterns → "Narrow without `!` or `as`".
		it('passes a falsy value through and refuses absence with the message it was given', () => {
			expect(requireValue(0)).toBe(0)
			expect(requireValue('')).toBe('')
			expect(requireValue(false)).toBe(false)
			expect(() => requireValue(undefined)).toThrow(new Error('Value is required'))
			expect(() => requireValue(null, 'port is required')).toThrow(new Error('port is required'))
		})

		// guides/test.md → Patterns → "Cross an unchecked boundary".
		it('reads an absent key as undefined and refuses an uncallable method and a null target', () => {
			const closed = createRecorder<[]>()
			const handle: unknown = { label: 'ledger', close: closed.handler }

			const close: unknown = readProperty(handle, 'close')
			invokeUnchecked<void>(handle, close, [])
			expect(closed.count).toBe(1)

			const label = readProperty<unknown>(handle, 'label')
			expect(typeof label === 'string').toBe(true)

			expect(readProperty<string>(handle, 'absent')).toBeUndefined()
			expect(() => invokeUnchecked<void>(handle, 'close', [])).toThrow(
				new TypeError('Method must be callable'),
			)
			expect(() => readProperty<string>(null, 'label')).toThrow(
				new TypeError('Target must be an object or function'),
			)
		})

		// guides/test.md → Patterns → "Flatten headers into one record".
		it('lowercases a header name, combines a repeated one, and freezes the record', () => {
			expect(flattenHeaders({ 'Content-Type': 'application/json' })).toStrictEqual({
				'content-type': 'application/json',
			})
			expect(
				flattenHeaders([
					['x-run', '1'],
					['X-Run', '2'],
				]),
			).toStrictEqual({ 'x-run': '1, 2' })
			expect(Object.isFrozen(flattenHeaders(new Headers({ accept: 'text/plain' })))).toBe(true)
		})

		// guides/test.md → Patterns → "Drain an async source". The fence declares its generator and its
		// stream inline; `createAsyncSource` and `createStreamSource` are the same two sources, already
		// standing in tests/setup.ts because every project's suites drain them.
		it('drains an async iterable and a readable stream into arrays in yield order', async () => {
			expect(await collect(createAsyncSource(['a', 'b']))).toStrictEqual(['a', 'b'])
			expect(await collectStream(createStreamSource([1, 2]))).toStrictEqual([1, 2])
		})

		// guides/test.md → Patterns → "Wait for a named condition", the `waitForCondition` arm. The
		// fence's `isBuilt` reads for an artifact a build outside the test produces, so a real scratch
		// directory takes that place and a real file appears in it while the wait is reading.
		it('reads until the artifact is on disk, then resolves', async () => {
			const scratch = createScratch({ prefix: 'guide-build-' })
			try {
				const artifact = join(scratch.path, 'dist/index.js')
				const pending = setTimeout(() => {
					scratch.write('dist/index.js', 'export {}\n')
				}, 20)
				try {
					await waitForCondition('artifact is on disk', () => existsSync(artifact), {
						budget: 2000,
						interval: 25,
					})
				} finally {
					clearTimeout(pending)
				}
				expect(scratch.read('dist/index.js')).toBe('export {}\n')
			} finally {
				scratch.destroy()
			}
		})

		// guides/test.md → Patterns → "Wait for a named condition", the `retryUntil` arm. The fence's
		// `origin` is a server the test started, so a real one answers here: its health route reports
		// `starting` once and `ok` after that, which is the reading the predicate is there to reject.
		it('returns the first produced value the predicate accepts', async () => {
			const requests = new TestCounter()
			const server = createServer((_request, response) => {
				if (requests.count > 0) {
					response.end('ok')
					return
				}
				requests.increment()
				response.statusCode = 503
				response.end('starting')
			})
			const loopback = await createLoopback(server)
			try {
				const body = await retryUntil(
					'health endpoint answers',
					async () => (await fetch(`${loopback.url}/health`)).text(),
					(text) => text === 'ok',
					{ budget: 2000, attempts: 20 },
				)
				expect(body).toBe('ok')
			} finally {
				await loopback.destroy()
			}
		})

		// guides/test.md → Patterns → "Wait for a named condition", the `waitForEvent` arm. The fence's
		// `child` is scene, so a real `EventEmitter` stands in its place: it registers the listener the
		// subscriber hands it and delivers a real `exit` tuple to it. Its own live listener count is how
		// the cleanup is read — the count can only fall back to zero because `waitForEvent` ran the
		// cleanup the subscriber returned, and it ran it on delivery rather than on timeout or abort.
		it('resolves with the delivered tuple and runs the returned cleanup on delivery', async () => {
			const exits = new EventEmitter()

			const parked = waitForEvent<[code: number, signal: string | null]>((listener) => {
				exits.on('exit', listener)
				return () => {
					exits.off('exit', listener)
				}
			}, 'child exits')
			expect(exits.listenerCount('exit')).toBe(1)

			exits.emit('exit', 0, null)

			expect(await parked).toStrictEqual([0, null])
			expect(exits.listenerCount('exit')).toBe(0)
		})

		// guides/test.md → Patterns → "Wait for a named condition", the throw-asymmetry fence.
		it('propagates a condition throw and keeps a producer throw as the exhaustion cause', async () => {
			const unreachable = new Error('registry unreachable')

			const refused: unknown = await waitForCondition('never holds', () => {
				throw unreachable
			}).catch((reason: unknown) => reason)
			expect(refused === unreachable).toBe(true)

			const exhausted: unknown = await retryUntil(
				'registry answers',
				(): string => {
					throw unreachable
				},
				() => true,
				{ budget: 30, interval: 10 },
			).catch((reason: unknown) => reason)
			expect(exhausted).toBeInstanceOf(Error)
			const error = requireValue(exhausted instanceof Error ? exhausted : undefined)
			expect(error.message.startsWith('Retry "registry answers" did not succeed within 30ms')).toBe(
				true,
			)
			expect(error.cause === unreachable).toBe(true)
		})

		// guides/test.md → Patterns → "Wait for a sentence to arrive". The fence's reading is a
		// variable a pair of real timers moves, which is the smallest reading that passes through the
		// frame carrying both sentences at once, and that frame is the one `absent` waits past.
		it('resolves on the reading that carries the arrival without the departure', async () => {
			const painted = new TestValue('Signed out')
			const arriving = setTimeout(() => {
				painted.value = 'Signed out Signed in'
			}, 10)
			const settled = setTimeout(() => {
				painted.value = 'Signed in'
			}, 30)
			try {
				expect(
					await waitForText(
						'the session line replaces the prompt',
						() => painted.value,
						'Signed in',
						{ absent: 'Signed out', budget: 2000 },
					),
				).toBe('Signed in')
			} finally {
				clearTimeout(arriving)
				clearTimeout(settled)
			}

			const refused: unknown = await waitForText('anything', () => painted.value, '').catch(
				(reason: unknown) => reason,
			)
			expect(requireValue(refused instanceof Error ? refused : undefined).message).toBe(
				'Text expectation must not be empty',
			)
		})

		// guides/test.md → Patterns → "Copy a JSON value".
		it('copies an interface-typed value to fresh references and refuses a non-finite member', () => {
			const original: JSONCopyFixture = { name: 'a', tags: ['x'] }
			const copy: JSONCopyFixture = roundTripJSON(original)
			expect(copy).toStrictEqual({ name: 'a', tags: ['x'] })
			expect(copy.tags === original.tags).toBe(false)

			expect(roundTripJSON(-0)).toBe(0)
			const refusal = captureError(() => roundTripJSON({ a: [{ b: NaN }] }))
			expect(requireValue(refusal instanceof Error ? refusal : undefined).message).toBe(
				'JSON values must contain finite numbers',
			)
		})

		// guides/test.md → Patterns → "Prove a guard is total". The fence is a consumer's parameterized
		// body, so a real total guard fills `guard`: `isSerializableRecord`, which tests/setup.ts already
		// runs the workspace's serializable-record decisions through. Its contract refuses every member
		// of the corpus, and `expected` names the reading each refusal rests on rather than repeating a
		// literal the loop could have derived from the corpus itself.
		it('survives every hostile value and answers what the guard contract requires', () => {
			const guard = isSerializableRecord
			const expected: readonly boolean[] = [
				false, // the self-referential record — serialization throws on the cycle
				false, // the revoked proxy — the prototype read throws
				false, // the property proxy — serialization's property read throws
				false, // the key proxy — serialization's key enumeration throws
				false, // the prototype proxy — the prototype read throws
				false, // the null-prototype record — its prototype is not the default one
				false, // the array-target proxy — its prototype is Array's
				false, // the self-referential array — its prototype is Array's
				false, // the sparse array — its prototype is Array's
				false, // the hidden-key record — its enumerable self-reference cycles serialization
				false, // the named getter — serialization's property read throws
			]

			const values = createHostileValues()
			expect(expected.length).toBe(values.length)

			for (const [index, value] of values.entries()) {
				expect(() => {
					expect(guard(value), `hostile value ${index}`).toBe(expected[index])
				}, `hostile value ${index}`).not.toThrow()
			}
		})

		// guides/test.md → Patterns → "Prove a wire fixpoint".
		it('reproduces the canonical wire after a parse across an untrusted JSON boundary', () => {
			const schema: Schema = { name: 'ledger', fields: ['id', 'amount'] }

			const wire = JSON.stringify(serializeSchema(schema))
			const received = requireValue(parseSchema(JSON.parse(wire), isSerializableRecord))

			expect(JSON.stringify(serializeSchema(received))).toBe(wire)
		})

		// guides/test.md → Patterns → "Drive a statechart table". The worked table and the harness
		// fences beside it drive a real disclosure in a browser, and this project runs with the
		// browser disabled, so their values are pinned in `tests/src/browser/journeys/factories.test.ts`. The
		// attribute and status fence is this environment's own, and it carries here.
		it('publishes the attribute names and the run order a gate outside the page reads', () => {
			expect(STATECHART_ATTRIBUTES.status).toBe('data-statechart-status')
			expect(STATECHART_ATTRIBUTES.scenario).toBe('data-statechart-scenario')
			expect(STATECHART_STATUSES[0]).toBe('pending')
			expect(STATECHART_STATUSES.includes('running')).toBe(true)
		})

		// guides/test.md → Patterns → "Drive a statechart table". The refusal fence is
		// host-independent, so it carries here rather than in the browser suite beside the two that
		// drive a document.
		it('names a refused build in the sentence the runner and the harness share', () => {
			expect(buildRefusal('the summary leaves it closed', new Error('no fixture')).message).toBe(
				'the summary leaves it closed: build refused',
			)
		})

		// guides/test.md → Patterns → "Read decision matrices".
		it('parses, validates, resolves, and audits a worked matrix fixture against an external engine', () => {
			const scratch = createScratch({
				files: {
					'lamps.md': [
						'# Lamps',
						'',
						'Whether a lamp is lit.',
						'',
						'## Reading',
						'',
						'- Each row concludes `lit`.',
						'',
						'## Axes',
						'',
						'| column | part      | from       |',
						'| ------ | --------- | ---------- |',
						'| switch | condition | Switch     |',
						'| power  | condition | Watts      |',
						'| lit    | outcome   | `yes`/`no` |',
						'',
						'## Rows',
						'',
						'| id      | switch | power | lit | why            | state     | today |',
						'| ------- | ------ | ----- | --- | -------------- | --------- | ----- |',
						'| lamps-1 | on     | 5..50 | yes | Enough power.  | holds     |       |',
						'| lamps-2 | off    |       | no  | Switch is off. | owed bulb | yes   |',
					].join('\n'),
				},
			})
			try {
				const scopes = listMatrices(scratch.path)
				const all = readMatrices(scratch.path)
				const matrix = readMatrix(scratch.path, requireValue(scopes[0]))
				const parsed = parseMatrix('lamps', requireValue(scratch.read('lamps.md')))
				const subject = { switch: 'on', power: 10 }

				expect(scopes).toStrictEqual(['lamps'])
				expect(resolveMatrix(matrix, subject, 'today')).toStrictEqual({ lit: 'yes' })
				expect(traceMatrix(matrix, subject, 'today').outcomes).toStrictEqual({ lit: 'yes' })
				expect(renderMatrixFindings(scanMatrix(parsed))).toBe('')
				expect(scanMatrix(parsed)).toStrictEqual([])
				const transitions = parseMatrix(
					'gate',
					[
						'# Gate',
						'',
						'Gate open and close transitions.',
						'',
						'## Reading',
						'',
						'- Each cell concludes `to`.',
						'',
						'## Axes',
						'',
						'| column | part      | from       |',
						'| ------ | --------- | ---------- |',
						'| from   | condition | Prior      |',
						'| event  | condition | Action     |',
						'| to     | outcome   | Next state |',
						'',
						'## Transitions',
						'',
						'| id     | from          | event | to     | why           | state | today |',
						'| ------ | ------------- | ----- | ------ | ------------- | ----- | ----- |',
						'| gate-1 | closed \\| open | open  | open   | Opens gate.   | holds |       |',
						'| gate-2 | closed \\| open | close | closed | Closes gate.  | holds |       |',
					].join('\n'),
				)
				expect(
					scanMatrixTransitions(transitions, {
						states: ['closed', 'open'],
						events: ['open', 'close'],
						initial: ['closed'],
					}),
				).toStrictEqual([])
				expect(
					findMatrixWitness(requireValue(matrix.rows[0]), requireValue(matrix.rows[1])),
				).toBeUndefined()
				expect(
					scanMatrixCases(matrix, [{ subject, observed: { lit: 'yes' } }], 'today'),
				).toStrictEqual([])
				expect(scanMatrixSilent(matrix, [subject], 'lit', 'today')).toStrictEqual([])
				expect(
					scanMatrixIdle(matrix, [subject, { switch: 'off', power: 0 }], 'today'),
				).toStrictEqual([])
				expect(collectMatrixValues(matrix, 'switch')).toStrictEqual(['on', 'off'])
				expect(scanMatrixUnlisted(matrix, 'switch', ['on', 'off'])).toStrictEqual([])
				expect(scanMatrixSpoken(matrix, [[/\bswitch\b/iu, ['switch']]])).toStrictEqual([])
				expect(renderMatrixOwed(collectMatrixOwed(all))).toBe('owed bulb: 1 rows, lamps-2')
				expect(
					scanMatrixReason(
						matrix,
						[subject],
						{
							validate: () => ({ valid: true, errors: [] }),
							reason: () => ({
								reasoning: 'logical',
								rules: [
									{ id: 'lamps-1', state: 'met' },
									{ id: 'lamps-2', state: 'unmet' },
								],
							}),
						},
						'today',
					),
				).toStrictEqual([])
				expect(buildMatrixSubjects({ switch: ['on', 'off'] })).toStrictEqual([
					{ switch: 'on' },
					{ switch: 'off' },
				])
				expect(dropMatrixRow(matrix, 'lamps-2').rows).toHaveLength(1)
				expect(
					requireValue(
						replaceMatrixRow(matrix, 'lamps-2', (row) => ({ ...row, state: 'holds' })).rows[1],
					).state,
				).toBe('holds')
				expect(
					requireValue(replaceMatrixOutcome(matrix, 'lamps-1', 'lit', 'no').rows[0]).outcomes,
				).toStrictEqual([{ key: 'lit', value: 'no' }])
				expect(requireValue(replaceMatrixWhy(matrix, 'lamps-1', 'Dark room.').rows[0]).why).toBe(
					'Dark room.',
				)
				expect(scanMatrix(appendMatrixConflict(matrix, 'lamps-1', 'lit', 'no'))).toHaveLength(2)
				expect(filterMatrixRows(matrix, (row) => row.state === 'holds').rows).toHaveLength(1)
			} finally {
				scratch.destroy()
			}
		})

		// guides/test.md → Patterns → "Check TLA-ts state models".
		it('lists, scans, cites, model-checks, and renders a worked TLA-ts model', async () => {
			const spec = [
				'// Traces: src/gate.ts:1',
				'const state: { open: boolean } = { open: false }',
				'export function toggle(): void { state.open = !state.open }',
				'export function valid(): boolean { return state.open || !state.open }',
			].join('\n')
			const entry = {
				name: 'gate',
				subjects: ['src/gate.ts'],
				deadlock: false,
				invariants: ['valid'],
				states: 8,
				controls: [{ target: 'valid', from: 'state.open || !state.open', to: '!state.open' }],
			}
			const scratch = createScratch({
				files: {
					'src/gate.ts': 'export const open = false\n',
					'tla/gate.tla.ts': spec,
				},
			})
			try {
				const names = listTLASpecs(`${scratch.path}/tla`)
				const source = readTLASpec(`${scratch.path}/tla`, requireValue(names[0]))
				expect(names).toStrictEqual(['gate'])
				expect(extractTLACitations(source).traces).toStrictEqual(['src/gate.ts:1'])
				expect(scanTLASource('gate', source)).toStrictEqual([])
				expect(scanTLACitations(scratch.path, entry, source)).toStrictEqual([])
				const result = await scanTLA(
					{
						compile: async () => ({
							source: '',
							config: 'INVARIANT valid',
							exportCounts: { functions: 2, called: 2, calledOnLiterals: 0 },
							notes: [],
							preparedModules: [{ name: 'ESNative' }],
						}),
						parseConfig: () => ({ invariants: ['valid'], checkDeadlock: false }),
						formatValue: String,
						check: async (input) => ({
							status: input.isContinued === true ? 'success' : 'invariant-violation',
							generatedStates: 2,
							distinctStates: 2,
							queuedStates: 0,
							depth: 1,
							...(input.isContinued === true ? {} : { violation: { name: 'valid', trace: [] } }),
						}),
					},
					entry,
					source,
				)
				expect(result.findings).toStrictEqual([])
				expect(
					describeTLAFinding({ name: 'gate', rule: 'header', detail: 'Missing header.' }),
				).toBe('gate [header]: Missing header.')
				expect(renderTLAFindings([])).toBe('')
			} finally {
				scratch.destroy()
			}
		})

		// guides/test.md → Patterns → "Read a source inventory". The root is this workspace, as the
		// fence's own comment says it is, so the keys are this package's real files.
		it('keys a walk workspace-relative, takes a named file whatever the filter says, and excludes below a directory', () => {
			const workspace = resolveRoot(import.meta)

			expect(
				Object.keys(readInventory(workspace, ['src/core'], { extensions: ['.ts'] })),
			).toStrictEqual([
				'src/core/Teardown.ts',
				'src/core/constants.ts',
				'src/core/factories.ts',
				'src/core/helpers.ts',
				'src/core/index.ts',
				'src/core/matrices/constants.ts',
				'src/core/matrices/helpers.ts',
				'src/core/matrices/index.ts',
				'src/core/matrices/parsers.ts',
				'src/core/matrices/types.ts',
				'src/core/tla/constants.ts',
				'src/core/tla/helpers.ts',
				'src/core/tla/index.ts',
				'src/core/tla/types.ts',
				'src/core/types.ts',
				'src/core/validators.ts',
			])

			expect(
				Object.keys(
					readInventory(workspace, ['package.json', 'src/core'], { extensions: ['.ts'] }),
				),
			).toStrictEqual([
				'package.json',
				'src/core/Teardown.ts',
				'src/core/constants.ts',
				'src/core/factories.ts',
				'src/core/helpers.ts',
				'src/core/index.ts',
				'src/core/matrices/constants.ts',
				'src/core/matrices/helpers.ts',
				'src/core/matrices/index.ts',
				'src/core/matrices/parsers.ts',
				'src/core/matrices/types.ts',
				'src/core/tla/constants.ts',
				'src/core/tla/helpers.ts',
				'src/core/tla/index.ts',
				'src/core/tla/types.ts',
				'src/core/types.ts',
				'src/core/validators.ts',
			])

			expect(
				Object.keys(
					readInventory(workspace, ['src/core'], {
						extensions: ['.ts'],
						exclude: ['src/core/index.ts'],
					}),
				),
			).toStrictEqual([
				'src/core/Teardown.ts',
				'src/core/constants.ts',
				'src/core/factories.ts',
				'src/core/helpers.ts',
				'src/core/matrices/constants.ts',
				'src/core/matrices/helpers.ts',
				'src/core/matrices/index.ts',
				'src/core/matrices/parsers.ts',
				'src/core/matrices/types.ts',
				'src/core/tla/constants.ts',
				'src/core/tla/helpers.ts',
				'src/core/tla/index.ts',
				'src/core/tla/types.ts',
				'src/core/types.ts',
				'src/core/validators.ts',
			])

			expect(
				Object.keys(
					readInventory(workspace, ['src'], {
						extensions: ['.ts'],
						exclude: ['src/server', 'src/browser'],
					}),
				),
			).toStrictEqual([
				'src/core/Teardown.ts',
				'src/core/constants.ts',
				'src/core/factories.ts',
				'src/core/helpers.ts',
				'src/core/index.ts',
				'src/core/matrices/constants.ts',
				'src/core/matrices/helpers.ts',
				'src/core/matrices/index.ts',
				'src/core/matrices/parsers.ts',
				'src/core/matrices/types.ts',
				'src/core/tla/constants.ts',
				'src/core/tla/helpers.ts',
				'src/core/tla/index.ts',
				'src/core/tla/types.ts',
				'src/core/types.ts',
				'src/core/validators.ts',
			])

			expect(
				readInventory(workspace, ['src/core/index.ts'], {
					extensions: ['.ts'],
					exclude: ['src/core'],
				}),
			).toStrictEqual({})
		})

		// guides/test.md → Patterns → "Own a temporary directory", the allocation half.
		it('reads back what it wrote, refuses an escape, and nests one allocation in another', () => {
			const scratch = createScratch({ prefix: 'guide-', files: { 'src/index.ts': 'export {}\n' } })
			try {
				expect(scratch.read('src/index.ts')).toBe('export {}\n')
				expect(scratch.has('src')).toBe(true)
				expect(() => scratch.read('src')).toThrow('Scratch path is a directory: src')
				expect(scratch.read('missing.ts')).toBeUndefined()
				expect(() => scratch.write('../escape.ts', '')).toThrow(
					'Path outside scratch directory: ../escape.ts',
				)

				expect(scratch.write('src/notes.ts', 'export {}\n')).toBe(
					join(scratch.path, 'src/notes.ts'),
				)

				scratch.ensure('empty')
				expect(scratch.names()).toStrictEqual(['empty', 'src'])
				expect(scratch.names('empty')).toStrictEqual([])

				const child = createScratch({ parent: scratch.path, prefix: 'child-' })
				expect(scratch.names().length).toBe(3)
				child.destroy()
				expect(scratch.names().length).toBe(2)
			} finally {
				scratch.destroy()
			}
		})

		// guides/test.md → Patterns → "Own a temporary directory", the link half. The fence links a
		// directory, so it runs where the host makes one: `supportsDirectoryLinks` reads that host as it
		// stands rather than naming a platform.
		it.skipIf(!supportsDirectoryLinks())(
			'acts at a link rather than through it, and leaves what a removed link pointed at',
			() => {
				const scratch = createScratch({
					prefix: 'guide-',
					files: { 'src/index.ts': 'export {}\n' },
				})
				const outside = createScratch({ prefix: 'outside-', files: { 'read.ts': 'export {}\n' } })
				try {
					scratch.ensure('empty')

					expect(scratch.link('gate', outside.path)).toBe(join(scratch.path, 'gate'))
					expect(scratch.read('gate/read.ts')).toBe('export {}\n')

					expect(scratch.ensure('gate/made')).toBe(join(scratch.path, 'gate/made'))
					expect(outside.names()).toStrictEqual(['made', 'read.ts'])
					expect(scratch.names('gate')).toStrictEqual(['made', 'read.ts'])

					expect(() => scratch.link('gate', outside.path)).toThrow('EEXIST')

					scratch.link('dangling', 'missing.ts')
					expect(scratch.has('dangling')).toBe(true)
					expect(scratch.read('dangling')).toBeUndefined()

					scratch.remove('dangling')
					expect(scratch.has('dangling')).toBe(false)
					expect(() => scratch.remove('missing.ts')).not.toThrow()
					scratch.remove('src')
					expect(scratch.names()).toStrictEqual(['empty', 'gate'])

					scratch.destroy()
					expect(() => scratch.destroy()).not.toThrow()
					expect(outside.has('made')).toBe(true)
				} finally {
					scratch.destroy()
					outside.destroy()
				}
			},
		)

		// guides/test.md → Patterns → "Own a temporary directory", the `destroyScratch` fence. Nothing
		// holds this allocation, so the retry resolves on its first attempt.
		it('awaits the removal of an allocation a holder may still be releasing', async () => {
			const workspace = createScratch({ prefix: 'build-' })

			await destroyScratch(workspace)

			expect(existsSync(workspace.path)).toBe(false)
		})

		// guides/test.md → Patterns → "Give everything back in one hook". The fence's consumer registers
		// the hook beside the list, so the transcription does too and the hook really runs.
		describe('one cleanup hook', () => {
			const teardown = createTeardown()

			// This package registers no hook of its own, so the consumer writes this line once.
			afterEach(() => teardown.destroy())

			it('runs its cleanup newest-first and empties the list', async () => {
				const order: string[] = []
				teardown.add(() => {
					order.push('opened first')
				})
				teardown.add(async () => {
					await Promise.resolve()
					order.push('opened second')
				})
				expect(teardown.count).toBe(2)

				await teardown.destroy()
				expect(order).toStrictEqual(['opened second', 'opened first'])
				expect(teardown.count).toBe(0)
			})
		})

		// guides/test.md → Patterns → "Answer a real request on a loopback port".
		it('answers on an IPv4 loopback port the host picked, then closes idempotently', async () => {
			const server = createServer((_request, response) => {
				response.end('ok')
			})

			const loopback = await createLoopback(server)

			expect(loopback.url).toBe(`http://127.0.0.1:${loopback.port}`)
			expect(loopback.port).toBeGreaterThan(0)

			const response = await fetch(loopback.url)
			expect(await response.text()).toBe('ok')

			await loopback.destroy()
			expect(await loopback.destroy()).toBeUndefined()
			expect(server.listening).toBe(false)
		})

		// guides/test.md → Patterns → "Request an HTTP upgrade". The server is a real one on a real
		// loopback port, so each arm is what a client read off the wire rather than a literal.
		it('reports the refused arm, the claimed arm, and the budget a silent server runs out', async () => {
			const detached: Duplex[] = []
			const server = createServer((_request, response) => {
				response.statusCode = 426
				response.end('upgrade required')
			})
			const loopback = await createLoopback(server)
			try {
				expect(await requestUpgrade(loopback.port, { path: '/socket' })).toStrictEqual({
					claimed: false,
					status: 426,
				})

				server.on('upgrade', (request, socket) => {
					detached.push(socket)
					if (request.url !== '/socket') return
					socket.write(
						'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Protocol: ledger.v2\r\n\r\n',
					)
				})

				const claimed = await requestUpgrade(loopback.port, {
					path: '/socket',
					protocols: ['ledger.v2', 'ledger.v1'],
				})
				expect(claimed).toStrictEqual({ claimed: true, protocol: 'ledger.v2' })
				expect(claimed.claimed ? claimed.protocol : undefined).toBe('ledger.v2')

				const expired: unknown = await requestUpgrade(loopback.port, {
					path: '/silent',
					budget: 50,
				}).catch((reason: unknown) => reason)
				const refusal = requireValue(expired instanceof Error ? expired : undefined)
				expect(refusal.message).toBe(
					`Upgrade request to 127.0.0.1:${loopback.port}/silent was not answered within 50ms`,
				)
			} finally {
				for (const socket of detached) socket.destroy()
				await loopback.destroy()
			}
		})

		// guides/test.md → Patterns → "Probe what the host supports". The fence is itself a gated case,
		// so it transcribes as one: the skip cites the mechanism the proof rests on rather than a host.
		it.skipIf(!supportsFileLinks())('reads a file through a link', () => {
			const scratch = createScratch({ files: { 'source.txt': 'linked' } })
			try {
				scratch.link('gate.txt', 'source.txt')
				expect(scratch.read('gate.txt')).toBe('linked')
			} finally {
				scratch.destroy()
			}
		})

		// guides/test.md → Patterns → "Replay response cookies". The origin is a real loopback server
		// spelling real `Set-Cookie` fields, so the jar reads what an origin sends rather than a literal.
		it('replays what a real origin set, and drops a cookie on Max-Age=0', async () => {
			const server = createServer((request, response) => {
				if (request.url === '/session' && request.method === 'POST') {
					response.setHeader('set-cookie', [
						'session=abc; Path=/; HttpOnly',
						'theme=dark; Max-Age=600',
					])
					response.end('signed in')
					return
				}
				if (request.url === '/session' && request.method === 'DELETE') {
					response.setHeader('set-cookie', ['session=; Path=/; Max-Age=0'])
					response.end('signed out')
					return
				}
				const carried = request.headers.cookie ?? ''
				response.end(carried.includes('session=abc') ? 'signed in' : 'signed out')
			})
			const loopback = await createLoopback(server)
			try {
				const jar = createCookieJar()

				const signIn = await fetch(`${loopback.url}/session`, { method: 'POST' })
				expect(jar.capture(signIn)).toStrictEqual([
					'session=abc; Path=/; HttpOnly',
					'theme=dark; Max-Age=600',
				])
				expect(jar.read('session')).toBe('abc')
				expect(jar.header).toBe('session=abc; theme=dark')

				const profile = await fetch(`${loopback.url}/profile`, {
					headers: { cookie: jar.header ?? '' },
				})
				expect(await profile.text()).toBe('signed in')

				jar.capture(await fetch(`${loopback.url}/session`, { method: 'DELETE' }))
				expect(jar.read('session')).toBeUndefined()
				expect(jar.header).toBe('theme=dark')
			} finally {
				await loopback.destroy()
			}
		})

		// guides/test.md → Patterns → "Refuse a path outside the root in your own fixture".
		it('resolves a contained path and refuses a relative and an absolute escape', () => {
			const scratch = createScratch({ files: { 'src/index.ts': 'export {}\n' } })
			const base = scratch.path
			try {
				expect(resolveContained(base, 'src/index.ts')).toBe(join(base, 'src/index.ts'))
				expect(resolveContained(base, join(base, 'src/index.ts'))).toBe(join(base, 'src/index.ts'))
				expect(resolveContained(base, '../escape.ts')).toBeUndefined()
				expect(resolveContained(base, join(base, '../escape.ts'))).toBeUndefined()
				expect(resolveContained(base, '/etc/passwd')).toBeUndefined()
			} finally {
				scratch.destroy()
			}
		})

		// guides/test.md → Patterns → "Slice and feed incremental chunks".
		it('slices, partitions, and feeds incremental chunks through a parser', () => {
			const parser = new TestLineParser()
			expect(sliceChunks('abcde', 2)).toStrictEqual(['ab', 'cd', 'e'])
			expect(buildChunkSequences('ab', [1])).toStrictEqual([
				['a', 'b'],
				['', 'ab'],
				['a', 'b'],
				['ab', ''],
			])
			expect(partitionChunks('alpha\nbeta\n', seededRandom(1)).join('')).toBe('alpha\nbeta\n')
			expect(feedChunks(parser, ['al', 'pha\nbe', 'ta\n'])).toStrictEqual(['alpha', 'beta'])
		})

		// guides/test.md → Patterns → "Run Node probes and stop child processes".
		it('executes Node scripts and contained probes and terminates child processes', async () => {
			const scratch = createScratch({ files: { 'echo.mjs': "console.log('ready')" } })
			try {
				expect(executeNodeScript('echo.mjs', { directory: scratch.path }).output.trim()).toBe(
					'ready',
				)
				expect(executeNodeProbe(scratch.path, 'probe.mjs', "console.log('ok')")).toBe('ok')
			} finally {
				scratch.destroy()
			}

			const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
			terminatePid(child.pid)
			await terminateChild(child)

			const next = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
			const handle: ChildHandle = next
			expect(handle.kill('SIGKILL')).toBe(true)
			await terminateChild(next)
		})

		// guides/test.md → Patterns → "Read host load".
		it('reads host load and computes the busy share between two readings', () => {
			const before = readHostLoad()
			expect(before.processors.length).toBeGreaterThan(0)
			expect(before.free).toBeLessThanOrEqual(before.total)
			expect(before.resident).toBeGreaterThan(0)

			const after = readHostLoad()
			const share = computeHostBusy(before, after)
			expect(Number.isNaN(share) || (share >= 0 && share <= 1)).toBe(true)

			expect(computeHostBusy(before, before)).toBeNaN()
		})
	})

	// The README carries its own `readInventory` example, and until this case the inventory walked
	// `src`, `tests`, and `guides` alone, so the root README was read by nothing and the results it
	// states were never re-derived. Each expectation here comes from the live walk rather than from a
	// literal, so a file added under `src` reddens the README copy the way it already reddens the
	// guide's.
	describe('README examples', () => {
		const readme = requireValue(files['README.md'], 'Missing README: README.md')
		const workspace = resolveRoot(import.meta)

		it('states what each readInventory call it shows really returns', () => {
			const walked = readInventory(workspace, ['src/core', 'src/server'], { extensions: ['.ts'] })
			const text = normalizeComments(readme)

			expect(text).toContain(normalizeComments(renderKeys(Object.keys(walked))))

			expect(text).toContain(
				normalizeComments(JSON.stringify(requireValue(walked['src/core/index.ts']))),
			)

			expect(text).toContain(
				normalizeComments(
					renderKeys(
						Object.keys(
							readInventory(workspace, ['package.json', 'src/core'], { extensions: ['.ts'] }),
						),
					),
				),
			)

			expect(text).toContain(
				normalizeComments(
					renderKeys(
						Object.keys(
							readInventory(workspace, ['src/core'], {
								extensions: ['.ts'],
								exclude: ['src/core/index.ts'],
							}),
						),
					),
				),
			)

			expect(text).toContain(
				normalizeComments(
					renderKeys(
						Object.keys(
							readInventory(workspace, ['src'], {
								extensions: ['.ts'],
								exclude: ['src/server', 'src/browser'],
							}),
						),
					),
				),
			)
		})
	})
})
