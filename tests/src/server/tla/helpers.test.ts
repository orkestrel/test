import type { TLACase } from '@src/core'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { captureError, invokeUnchecked, readProperty } from '@src/core'
import { createScratch, listTLASpecs, readTLASpec, scanTLA, scanTLACitations } from '@src/server'
import * as tla from 'tla'
import { describe, expect, it } from 'vitest'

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
})
