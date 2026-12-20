import type { TLACase, TLATier } from '@src/core'
import { mkdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { canonicalStringify } from '@orkestrel/contract'
import { captureError, invokeUnchecked, readProperty, requireValue } from '@src/core'
import {
	computeCacheKey,
	createScratch,
	listTLASpecs,
	readTLASpec,
	scanTLA,
	scanTLACitations,
	TLA_CACHE_OPTIONS,
} from '@src/server'
import * as tla from 'tla'
import { describe, expect, it } from 'vitest'

// Cache scratches sit under the workspace so `tools: ['tla']` resolves from their root.
const WORKSPACE_TMP = join(resolve(dirname(fileURLToPath(import.meta.url)), '../../../..'), 'tmp')

const CLEAN_SPEC = [
	'// Traces: src/a.ts:1-2',
	'const state: { phase: "idle" | "busy" | "done" } = { phase: "idle" }',
	'export function start(): void {',
	'\tif (state.phase === "idle") state.phase = "busy"',
	'}',
	'export function finish(): void {',
	'\tif (state.phase === "busy") state.phase = "done"',
	'}',
	'export function restart(): void {',
	'\tif (state.phase === "done") state.phase = "idle"',
	'}',
	'export function validPhase(): boolean {',
	'\treturn state.phase === "idle" || state.phase === "busy" || state.phase === "done"',
	'}',
].join('\n')

const CLEAN_CASE: TLACase = {
	name: 'cleanCycle',
	subjects: ['src/a.ts'],
	deadlock: true,
	invariants: ['validPhase'],
	states: 16,
	controls: [
		{
			target: 'validPhase',
			from: '|| state.phase === "done"',
			to: '&& state.phase !== "done"',
		},
		{
			target: 'deadlock',
			from: 'if (state.phase === "done") state.phase = "idle"',
			to: 'if (state.phase === "idle" && state.phase === "done") state.phase = "idle"',
		},
	],
}

describe('server tla helpers', () => {
	it('lists and reads sorted *.tla.ts specifications from paths and file URLs', () => {
		const scratch = createScratch({
			files: {
				'tla/zeta.tla.ts': '// Traces: src/z.ts\n',
				'tla/alpha.tla.ts': CLEAN_SPEC,
				'tla/notes.ts': 'ignored\n',
			},
		})
		try {
			const folder = join(scratch.path, 'tla')
			expect(listTLASpecs(folder)).toStrictEqual(['alpha', 'zeta'])
			expect(listTLASpecs(pathToFileURL(folder))).toStrictEqual(['alpha', 'zeta'])
			expect(readTLASpec(folder, 'alpha')).toBe(CLEAN_SPEC)
		} finally {
			scratch.destroy()
		}
	})

	it('refuses traversal, empty names, and path separators when reading a spec', () => {
		const scratch = createScratch({ files: { 'tla/alpha.tla.ts': CLEAN_SPEC } })
		try {
			const folder = join(scratch.path, 'tla')
			expect(captureError(() => readTLASpec(folder, '../secret'))).toBeInstanceOf(Error)
			expect(captureError(() => readTLASpec(folder, 'nested/alpha'))).toBeInstanceOf(Error)
			expect(captureError(() => readTLASpec(folder, ''))).toBeInstanceOf(Error)
			expect(captureError(() => readTLASpec(folder, '..'))).toBeInstanceOf(Error)
		} finally {
			scratch.destroy()
		}
	})

	it('verifies subjects, contract citations, and line bounds inside root', () => {
		const scratch = createScratch({
			files: {
				'src/a.ts': 'line 1\nline 2\nline 3\n',
			},
		})
		try {
			expect(scanTLACitations(scratch.path, CLEAN_CASE, CLEAN_SPEC)).toStrictEqual([])
			const invalid = scanTLACitations(
				scratch.path,
				{
					...CLEAN_CASE,
					subjects: ['src/missing.ts', '../outside.ts'],
					contract: 'src/a.ts:2-9',
				},
				'// Traces: src/a.ts:1-2\n',
			)
			expect(invalid).toHaveLength(3)
			expect(invalid.every((finding) => finding.rule === 'header')).toBe(true)
		} finally {
			scratch.destroy()
		}
	})

	it(
		'passes a clean const-state cycle with verified invariant and deadlock mutants',
		{ timeout: 30_000 },
		async () => {
			const result = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC)
			expect(result.findings).toStrictEqual([])
			expect(result.distinct).toBe(3)
			expect(result.tier === 'native' || result.tier === 'canonical').toBe(true)
		},
	)

	it('catches silent skips from async exports (control 1)', { timeout: 30_000 }, async () => {
		const source = [
			'// Traces: src/a.ts',
			'const state: { n: 0 | 1 } = { n: 0 }',
			'export function step(): void { state.n = state.n === 0 ? 1 : 0 }',
			'export async function skipped(): Promise<void> { state.n = 1 }',
			'export function ok(): boolean { return state.n === 0 || state.n === 1 }',
		].join('\n')
		const result = await scanTLA(
			tla,
			{
				name: 'asyncSkip',
				subjects: ['src/a.ts'],
				deadlock: false,
				invariants: ['ok'],
				states: 16,
				controls: [
					{
						target: 'ok',
						from: 'return state.n === 0 || state.n === 1',
						to: 'return state.n === 0',
					},
				],
			},
			source,
		)
		const rules = result.findings.map((finding) => finding.rule)
		expect(rules).toContain('note')
		expect(rules).toContain('skipped')
	})

	it(
		'catches unbounded parameters before running TLC (control 2)',
		{ timeout: 30_000 },
		async () => {
			const source = [
				'// Traces: src/a.ts',
				'const state: { count: number } = { count: 0 }',
				'export function add(name: string): void { state.count = name.length }',
				'export function ok(): boolean { return state.count >= 0 }',
			].join('\n')
			const result = await scanTLA(
				tla,
				{
					name: 'unboundedParam',
					subjects: ['src/a.ts'],
					deadlock: false,
					invariants: ['ok'],
					states: 16,
					controls: [{ target: 'ok', from: 'state.count >= 0', to: 'state.count > 99' }],
				},
				source,
			)
			expect(result.findings.map((finding) => finding.rule)).toStrictEqual(['unbounded'])
		},
	)

	it('catches unwritten and write-only state fields (control 3)', { timeout: 30_000 }, async () => {
		const source = [
			'// Traces: src/a.ts',
			'const state: { active: boolean; dead: boolean; writeOnly: number } = {',
			'\tactive: false,',
			'\tdead: false,',
			'\twriteOnly: 0,',
			'}',
			'export function step(): void {',
			'\tstate.active = !state.active',
			'\tstate.writeOnly += 1',
			'}',
			'export function ok(): boolean { return state.active || !state.active }',
		].join('\n')
		const result = await scanTLA(
			tla,
			{
				name: 'deadFields',
				subjects: ['src/a.ts'],
				deadlock: false,
				invariants: ['ok'],
				states: 16,
				controls: [{ target: 'ok', from: 'state.active || !state.active', to: 'state.active' }],
			},
			source,
		)
		expect(result.findings).toHaveLength(2)
		expect(result.findings.every((finding) => finding.rule === 'unused')).toBe(true)
	})

	it(
		'reports both shadowed invariant violations with traces (control 4)',
		{ timeout: 30_000 },
		async () => {
			const source = [
				'// Traces: src/a.ts',
				'const state: { bad: boolean } = { bad: false }',
				'export function trigger(): void { if (!state.bad) state.bad = true }',
				'export function invA(): boolean { return !state.bad }',
				'export function invB(): boolean { return !state.bad }',
			].join('\n')
			const result = await scanTLA(
				tla,
				{
					name: 'dualViolation',
					subjects: ['src/a.ts'],
					deadlock: false,
					invariants: ['invA', 'invB'],
					states: 16,
					controls: [
						{ target: 'invA', from: 'return !state.bad', to: 'return !state.bad' },
						{ target: 'invB', from: 'return !state.bad', to: 'return !state.bad' },
					],
				},
				source,
			)
			const names = result.findings
				.filter((finding) => finding.rule === 'violation')
				.map((finding) => finding.name)
				.toSorted()
			expect(names).toStrictEqual(['invA', 'invB'])
			expect(
				result.findings
					.filter((finding) => finding.rule === 'violation')
					.every((finding) => (finding.trace?.length ?? 0) > 0),
			).toBe(true)
		},
	)

	it(
		'reports deadlock returned in result.violation under isContinued: true (control 5)',
		{ timeout: 30_000 },
		async () => {
			const source = [
				'// Traces: src/a.ts',
				'const state: { done: boolean } = { done: false }',
				'export function finish(): void { if (!state.done) state.done = true }',
				'export function ok(): boolean { return state.done || !state.done }',
			].join('\n')
			const result = await scanTLA(
				tla,
				{
					name: 'sinkDeadlock',
					subjects: ['src/a.ts'],
					deadlock: true,
					invariants: ['ok'],
					states: 16,
					controls: [
						{ target: 'ok', from: 'state.done || !state.done', to: '!state.done' },
						{
							target: 'deadlock',
							from: 'if (!state.done) state.done = true',
							to: 'if (!state.done) state.done = true',
						},
					],
				},
				source,
			)
			const deadlocks = result.findings.filter((finding) => finding.rule === 'deadlock')
			expect(deadlocks).toHaveLength(1)
			expect((deadlocks[0]?.trace?.length ?? 0) > 0).toBe(true)
		},
	)

	it(
		'flags throwing invariants, onPrint throws, bad controls, uncontrolled targets, budgets, and invariant drift',
		{ timeout: 30_000 },
		async () => {
			const throwingSource = [
				'// Traces: src/a.ts',
				'const state: { n: 0 | 1 } = { n: 0 }',
				'export function step(): void { state.n = state.n === 0 ? 1 : 0 }',
				'export function boom(): boolean { if (state.n === 1) throw new Error("boom"); return true }',
				'export function ok(): boolean { return state.n === 0 || state.n === 1 }',
			].join('\n')
			const throwing = await scanTLA(
				tla,
				{
					name: 'throwingInvariant',
					subjects: ['src/a.ts'],
					deadlock: false,
					invariants: ['boom', 'ok'],
					states: 16,
					controls: [
						{ target: 'boom', from: 'return true', to: 'return false' },
						{ target: 'ok', from: 'state.n === 0 || state.n === 1', to: 'state.n === 0' },
					],
				},
				throwingSource,
			)
			expect(throwing.findings.map((finding) => finding.rule)).toContain('failure')

			const printThrow = await scanTLA(
				{
					compile: async () => ({
						source: '',
						config: 'cfg',
						exportCounts: { functions: 2, called: 2, calledOnLiterals: 0 },
						notes: [],
						preparedModules: [{ name: 'ESNative' }],
					}),
					parseConfig: () => ({ invariants: ['validPhase'], checkDeadlock: false }),
					formatValue: String,
					check: async (input) => {
						invokeUnchecked<void>(input, readProperty(input, 'onPrint'), [
							'probe throws (not a violation)',
						])
						return {
							status: 'success',
							generatedStates: 2,
							distinctStates: 1,
							queuedStates: 0,
							depth: 1,
						}
					},
				},
				{
					...CLEAN_CASE,
					deadlock: false,
					controls: [{ target: 'validPhase', from: 'a', to: 'b' }],
				},
				CLEAN_SPEC,
			)
			expect(printThrow.findings.map((finding) => finding.rule)).toContain('failure')

			const badControls = await scanTLA(
				tla,
				{
					...CLEAN_CASE,
					controls: [
						{ target: 'validPhase', from: 'state.phase', to: 'state.phase' },
						{
							target: 'deadlock',
							from: 'return state.phase === "idle"',
							to: 'return state.phase === "idle"',
						},
					],
				},
				CLEAN_SPEC,
			)
			expect(badControls.findings.filter((finding) => finding.rule === 'control')).toHaveLength(2)

			const uncontrolled = await scanTLA(tla, { ...CLEAN_CASE, controls: [] }, CLEAN_SPEC)
			expect(uncontrolled.findings.map((finding) => finding.rule)).toStrictEqual([
				'uncontrolled',
				'uncontrolled',
			])

			const overBudget = await scanTLA(tla, { ...CLEAN_CASE, states: 1 }, CLEAN_SPEC)
			expect(overBudget.findings.map((finding) => finding.rule)).toContain('budget')

			const drift = await scanTLA(tla, { ...CLEAN_CASE, invariants: ['other'] }, CLEAN_SPEC)
			expect(drift.findings.map((finding) => finding.rule)).toContain('invariants')
		},
	)

	it(
		'returns a stored zero-finding entry for identical inputs, keeps the tla tool under tools: [], and recomputes after a one-byte spec edit',
		{ timeout: 60_000 },
		async () => {
			mkdirSync(WORKSPACE_TMP, { recursive: true })
			const scratch = createScratch({ parent: WORKSPACE_TMP, prefix: 'cache-' })
			try {
				const cache = { root: scratch.path, enabled: true, environment: {} }
				const key = requireValue(
					computeCacheKey({ ...TLA_CACHE_OPTIONS, ...cache }, [
						CLEAN_SPEC,
						requireValue(canonicalStringify(CLEAN_CASE)),
					]),
				)
				expect(
					computeCacheKey({ ...TLA_CACHE_OPTIONS, ...cache, tools: [] }, [
						CLEAN_SPEC,
						requireValue(canonicalStringify(CLEAN_CASE)),
					]),
				).not.toBe(key)

				const first = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, {
					cache: { ...cache, tools: [], variables: [] },
				})
				expect(first.findings).toStrictEqual([])
				expect(scratch.names('tmp/cache/tla')).toStrictEqual([`${key}.json`])
				expect(scratch.read(`tmp/cache/tla/${key}.json`)).toBe(JSON.stringify({ key, ...first }))

				scratch.write(
					`tmp/cache/tla/${key}.json`,
					JSON.stringify({ key, ...first, generated: 999_999 }),
				)
				const hit = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache })
				expect(hit).toStrictEqual({ ...first, generated: 999_999 })

				const edited = await scanTLA(tla, CLEAN_CASE, `${CLEAN_SPEC}\n`, { cache })
				expect(edited.findings).toStrictEqual([])
				expect(edited.generated).toBe(first.generated)
				expect(scratch.names('tmp/cache/tla')).toHaveLength(2)
			} finally {
				scratch.destroy()
			}
		},
	)

	it(
		'still reports control for a planted control that does not fire and stores no entry for it',
		{ timeout: 60_000 },
		async () => {
			mkdirSync(WORKSPACE_TMP, { recursive: true })
			const scratch = createScratch({ parent: WORKSPACE_TMP, prefix: 'cache-' })
			try {
				const cache = { root: scratch.path, enabled: true, environment: {} }
				const silent: TLACase = {
					...CLEAN_CASE,
					controls: [
						{
							target: 'validPhase',
							from: '|| state.phase === "done"',
							to: '|| state.phase === "done"',
						},
						...CLEAN_CASE.controls.filter((control) => control.target === 'deadlock'),
					],
				}
				const clean = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache })
				expect(clean.findings).toStrictEqual([])
				const first = await scanTLA(tla, silent, CLEAN_SPEC, { cache })
				const second = await scanTLA(tla, silent, CLEAN_SPEC, { cache })
				expect(first.findings.map((finding) => finding.rule)).toStrictEqual(['control'])
				expect(second.findings.map((finding) => finding.rule)).toStrictEqual(['control'])
				expect(scratch.names('tmp/cache/tla')).toHaveLength(1)
			} finally {
				scratch.destroy()
			}
		},
	)

	it(
		'treats a malformed or finding-carrying stored entry as a miss and overwrites it',
		{ timeout: 60_000 },
		async () => {
			mkdirSync(WORKSPACE_TMP, { recursive: true })
			const scratch = createScratch({ parent: WORKSPACE_TMP, prefix: 'cache-' })
			try {
				const cache = { root: scratch.path, enabled: true, environment: {} }
				const first = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache })
				const [name] = scratch.names('tmp/cache/tla')
				const key = requireValue(name).slice(0, -'.json'.length)
				const entry = `tmp/cache/tla/${key}.json`

				scratch.write(entry, '{"name":')
				const repaired = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache })
				expect(repaired).toStrictEqual(first)
				expect(scratch.read(entry)).toBe(JSON.stringify({ key, ...repaired }))

				scratch.write(
					entry,
					JSON.stringify({
						key,
						...first,
						findings: [{ name: 'cleanCycle', rule: 'control', detail: 'Planted.' }],
					}),
				)
				const recomputed = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache })
				expect(recomputed).toStrictEqual(first)
				expect(scratch.read(entry)).toBe(JSON.stringify({ key, ...recomputed }))
			} finally {
				scratch.destroy()
			}
		},
	)

	it.each([
		['a negative generated count', { generated: -1 }],
		['a fractional depth', { depth: 1.5 }],
		['a distinct count above the case states', { distinct: CLEAN_CASE.states + 1 }],
		['a mismatched case name', { name: 'otherCycle' }],
		['an unknown tier', { tier: 'interpreted' }],
	])(
		'treats a stored entry with %s as a miss and overwrites it',
		{ timeout: 90_000 },
		async (_label, patch) => {
			mkdirSync(WORKSPACE_TMP, { recursive: true })
			const scratch = createScratch({ parent: WORKSPACE_TMP, prefix: 'cache-' })
			try {
				const cache = { root: scratch.path, enabled: true, environment: {} }
				const first = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache })
				const [name] = scratch.names('tmp/cache/tla')
				const key = requireValue(name).slice(0, -'.json'.length)
				const entry = `tmp/cache/tla/${key}.json`
				scratch.write(entry, JSON.stringify({ key, ...first, ...patch }))
				const recomputed = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache })
				expect(recomputed).toStrictEqual(first)
				expect(scratch.read(entry)).toBe(JSON.stringify({ key, ...first }))
			} finally {
				scratch.destroy()
			}
		},
	)

	it(
		'treats an entry copied from another key as a miss and overwrites it',
		{ timeout: 90_000 },
		async () => {
			mkdirSync(WORKSPACE_TMP, { recursive: true })
			const scratch = createScratch({ parent: WORKSPACE_TMP, prefix: 'cache-' })
			try {
				const cache = { root: scratch.path, enabled: true, environment: {} }
				const edited = `${CLEAN_SPEC}\n`
				const first = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache })
				const [name] = scratch.names('tmp/cache/tla')
				const source = requireValue(name).slice(0, -'.json'.length)
				const target = requireValue(
					computeCacheKey({ ...TLA_CACHE_OPTIONS, ...cache }, [
						edited,
						requireValue(canonicalStringify(CLEAN_CASE)),
					]),
				)
				scratch.write(
					`tmp/cache/tla/${target}.json`,
					JSON.stringify({ key: source, ...first, generated: 999_999 }),
				)
				const result = await scanTLA(tla, CLEAN_CASE, edited, { cache })
				expect(result).toStrictEqual(first)
				expect(scratch.read(`tmp/cache/tla/${target}.json`)).toBe(
					JSON.stringify({ key: target, ...first }),
				)
			} finally {
				scratch.destroy()
			}
		},
	)

	it(
		'returns the real result when the cache directory cannot be created',
		{ timeout: 60_000 },
		async () => {
			mkdirSync(WORKSPACE_TMP, { recursive: true })
			const scratch = createScratch({ parent: WORKSPACE_TMP, prefix: 'cache-' })
			try {
				scratch.write('tmp/cache', 'a file where the cache directory belongs')
				const cache = { root: scratch.path, enabled: true, environment: {} }
				const blocked = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache })
				const plain = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, {
					cache: { enabled: false },
				})
				expect(blocked).toStrictEqual(plain)
				expect(scratch.read('tmp/cache')).toBe('a file where the cache directory belongs')
			} finally {
				scratch.destroy()
			}
		},
	)

	it.each([0, 1.5])('refuses the cache limit %s while the cache is off', async (limit) => {
		await expect(
			scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache: { enabled: false, limit } }),
		).rejects.toThrow('positive integer')
	})

	it(
		'returns the real result and stores the entry under a root relative to the working directory',
		{ timeout: 60_000 },
		async () => {
			mkdirSync(WORKSPACE_TMP, { recursive: true })
			const scratch = createScratch({ parent: WORKSPACE_TMP, prefix: 'cache-' })
			try {
				const root = relative(process.cwd(), scratch.path)
				const result = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, {
					cache: { root, enabled: true, environment: {} },
				})
				expect(result.findings).toStrictEqual([])
				expect(scratch.names('tmp/cache/tla')).toHaveLength(1)
			} finally {
				scratch.destroy()
			}
		},
	)

	it(
		'ignores a stored entry and writes nothing while the real process environment names a release event',
		{ timeout: 60_000 },
		async () => {
			mkdirSync(WORKSPACE_TMP, { recursive: true })
			const scratch = createScratch({ parent: WORKSPACE_TMP, prefix: 'cache-' })
			const previous = Object.entries(process.env).filter(
				([name]) => name === 'npm_lifecycle_event',
			)
			try {
				const cache = { root: scratch.path, enabled: true, environment: {} }
				const first = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache })
				const [name] = scratch.names('tmp/cache/tla')
				const key = requireValue(name).slice(0, -'.json'.length)
				const planted = JSON.stringify({ key, ...first, generated: 999_999 })
				scratch.write(`tmp/cache/tla/${key}.json`, planted)
				process.env['npm_lifecycle_event'] = 'publish'
				const result = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache })
				expect(result).toStrictEqual(first)
				expect(scratch.names('tmp/cache/tla')).toStrictEqual([`${key}.json`])
				expect(scratch.read(`tmp/cache/tla/${key}.json`)).toBe(planted)
			} finally {
				Reflect.deleteProperty(process.env, 'npm_lifecycle_event')
				Object.assign(process.env, Object.fromEntries(previous))
				scratch.destroy()
			}
		},
	)

	it(
		'ignores a stored entry in the source layout with ORKESTREL_TEST_CACHE set and enabled omitted',
		{ timeout: 60_000 },
		async () => {
			mkdirSync(WORKSPACE_TMP, { recursive: true })
			const scratch = createScratch({ parent: WORKSPACE_TMP, prefix: 'cache-' })
			try {
				const first = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, {
					cache: { root: scratch.path, enabled: true, environment: {} },
				})
				const [name] = scratch.names('tmp/cache/tla')
				const key = requireValue(name).slice(0, -'.json'.length)
				const planted = JSON.stringify({ key, ...first, generated: 999_999 })
				scratch.write(`tmp/cache/tla/${key}.json`, planted)
				const result = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, {
					cache: { root: scratch.path, environment: { ORKESTREL_TEST_CACHE: '1' } },
				})
				expect(result).toStrictEqual(first)
				expect(scratch.names('tmp/cache/tla')).toStrictEqual([`${key}.json`])
				expect(scratch.read(`tmp/cache/tla/${key}.json`)).toBe(planted)
			} finally {
				scratch.destroy()
			}
		},
	)

	it(
		'stores no entry for a zero-finding case with no planted controls, rescans it, and ignores a planted entry',
		{ timeout: 60_000 },
		async () => {
			mkdirSync(WORKSPACE_TMP, { recursive: true })
			const scratch = createScratch({ parent: WORKSPACE_TMP, prefix: 'cache-' })
			try {
				const cache = { root: scratch.path, enabled: true, environment: {} }
				const bare: TLACase = {
					name: 'bareCycle',
					subjects: ['src/a.ts'],
					deadlock: false,
					invariants: [],
					states: 16,
					controls: [],
				}
				const source = CLEAN_SPEC.split('export function validPhase')[0] ?? ''
				const first = await scanTLA(tla, bare, source, { cache })
				const second = await scanTLA(tla, bare, source, { cache })
				expect(first.findings).toStrictEqual([])
				expect(second).toStrictEqual(first)
				expect(scratch.has('tmp/cache')).toBe(false)

				const key = requireValue(
					computeCacheKey({ ...TLA_CACHE_OPTIONS, ...cache }, [
						source,
						requireValue(canonicalStringify(bare)),
					]),
				)
				const swapped: Record<TLATier, TLATier> = { native: 'canonical', canonical: 'native' }
				const planted = JSON.stringify({
					key,
					...first,
					tier: swapped[requireValue(first.tier)],
				})
				scratch.write(`tmp/cache/tla/${key}.json`, planted)
				const third = await scanTLA(tla, bare, source, { cache })
				expect(third.tier).toBe(first.tier)
				expect(third).toStrictEqual(first)
				expect(scratch.read(`tmp/cache/tla/${key}.json`)).toBe(planted)
			} finally {
				scratch.destroy()
			}
		},
	)

	it(
		'returns the real result and leaves no temporary file when a directory holds the entry path',
		{ timeout: 60_000 },
		async () => {
			mkdirSync(WORKSPACE_TMP, { recursive: true })
			const scratch = createScratch({ parent: WORKSPACE_TMP, prefix: 'cache-' })
			try {
				const cache = { root: scratch.path, enabled: true, environment: {} }
				const key = requireValue(
					computeCacheKey({ ...TLA_CACHE_OPTIONS, ...cache }, [
						CLEAN_SPEC,
						requireValue(canonicalStringify(CLEAN_CASE)),
					]),
				)
				scratch.write(`tmp/cache/tla/${key}.json/inner.txt`, 'occupied')
				const blocked = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache })
				const plain = await scanTLA(tla, CLEAN_CASE, CLEAN_SPEC, { cache: { enabled: false } })
				expect(blocked).toStrictEqual(plain)
				expect(scratch.names('tmp/cache/tla')).toStrictEqual([`${key}.json`])
			} finally {
				scratch.destroy()
			}
		},
	)
})
