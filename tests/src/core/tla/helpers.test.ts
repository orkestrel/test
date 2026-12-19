import {
	describeTLAFinding,
	extractTLACitations,
	renderTLAFindings,
	scanTLASource,
	TLA_DEFAULT_HEAP,
	TLA_DEFAULT_STORED,
	TLA_MUTATOR_METHODS,
	TLA_RULES,
	TLA_UNBOUNDED_TYPES,
} from '@src/core'
import { describe, expect, it } from 'vitest'

const CLEAN_SPEC = [
	'// Model: bounded toggle with indexed array field',
	'// Traces:',
	'// - src/core/example.ts (toggle)',
	'// Contract boundary: src/core/example.ts:10-20 (tests/src/core/example.test.ts)',
	'',
	'const state: { flags: boolean[]; active: boolean } = { flags: [false, false], active: false }',
	'',
	'export function toggle(slot: 0 | 1): void {',
	'\tstate.flags[slot] = !state.flags[slot]',
	'\tstate.active = state.flags[0] || state.flags[1]',
	'}',
	'',
	'export function consistent(): boolean {',
	'\treturn state.active === (state.flags[0] || state.flags[1])',
	'}',
].join('\n')

describe('core tla helpers', () => {
	it('exposes frozen default budgets and rule catalogs', () => {
		expect(TLA_DEFAULT_STORED).toBe(500_000)
		expect(TLA_DEFAULT_HEAP).toBe(500_000)
		expect(TLA_RULES).toContain('uncontrolled')
		expect(TLA_UNBOUNDED_TYPES).toContain('string')
		expect(TLA_MUTATOR_METHODS).toContain('push')
	})

	it('extracts inline and multi-line trace and contract citations from the leading comment block', () => {
		const inline = extractTLACitations(
			[
				'// Traces: src/a.ts:12',
				'// Contract boundary: tests/a.test.ts:4-18',
				'const x = 1',
				'// Traces: src/ignored.ts',
			].join('\n'),
		)
		expect(inline).toStrictEqual({
			traces: ['src/a.ts:12'],
			contracts: ['tests/a.test.ts:4-18'],
		})

		const multi = extractTLACitations(CLEAN_SPEC)
		expect(multi).toStrictEqual({
			traces: ['src/core/example.ts'],
			contracts: ['src/core/example.ts:10-20', 'tests/src/core/example.test.ts'],
		})
	})

	it('accepts a bounded const-state spec with type-only imports and conditional exit', () => {
		const source = [
			"import type { TLATier } from '@src/core'",
			'// Traces: src/core/example.ts',
			'const tier: TLATier = "native"',
			'const state: { flags: boolean[]; active: boolean } = { flags: [false, false], active: false }',
			'export function step(slot: 0 | 1): void {',
			'\tstate.flags[slot] = true',
			'\tif (state.active) {',
			'\t\tprocess.exit(0)',
			'\t}',
			'\tstate.active = state.flags[0] || state.flags[1]',
			'}',
			'export function ok(): boolean {',
			'\treturn tier === "native" && state.active === state.flags[0]',
			'}',
		].join('\n')
		expect(scanTLASource('clean', source)).toStrictEqual([])
		expect(scanTLASource('cleanArray', CLEAN_SPEC)).toStrictEqual([])
	})

	it('recognizes writes made through local helper parameters holding array state', () => {
		const source = [
			'// Traces: src/core/example.ts',
			'const state: { order: number[] } = { order: [-1, -1] }',
			'function touch(order: number[], slot: number): void {',
			'\torder[0] = slot',
			'}',
			'export function step(slot: 0 | 1): void {',
			'\ttouch(state.order, slot)',
			'}',
			'export function ok(): boolean {',
			'\treturn state.order[0] !== undefined',
			'}',
		].join('\n')
		expect(scanTLASource('helperWrite', source)).toStrictEqual([])
	})

	it('flags value imports, side-effect imports, dynamic imports, and require calls', () => {
		const valueImport = scanTLASource(
			'val',
			"// Traces: src/a.ts\nimport { foo } from './foo'\nexport function ok(): boolean { return Boolean(foo) }",
		)
		const sideEffect = scanTLASource(
			'side',
			"// Traces: src/a.ts\nimport './foo'\nexport function ok(): boolean { return true }",
		)
		const dynamicImport = scanTLASource(
			'dyn',
			"// Traces: src/a.ts\nexport function load(): unknown { return import('./foo') }",
		)
		const reqCall = scanTLASource(
			'req',
			"// Traces: src/a.ts\nexport function load(): unknown { return require('node:fs') }",
		)
		expect(valueImport.map((finding) => finding.rule)).toContain('import')
		expect(sideEffect.map((finding) => finding.rule)).toContain('import')
		expect(dynamicImport.map((finding) => finding.rule)).toContain('import')
		expect(reqCall.map((finding) => finding.rule)).toContain('import')
	})

	it('flags unconditional process.exit(0) even after a closed conditional block', () => {
		const source = [
			'// Traces: src/a.ts',
			'const state: { done: boolean } = { done: false }',
			'export function stop(): void {',
			'\tif (state.done) { return }',
			'\tstate.done = true',
			'\tprocess.exit(0)',
			'}',
			'export function ok(): boolean { return state.done || !state.done }',
		].join('\n')
		expect(scanTLASource('exit', source).map((finding) => finding.rule)).toStrictEqual(['exit'])
	})

	it('flags missing trace headers', () => {
		const source = 'export function ok(): boolean { return true }\n'
		expect(scanTLASource('noHeader', source).map((finding) => finding.rule)).toStrictEqual([
			'header',
		])
	})

	it('flags bare, generic, defaulted, and untyped parameters as unbounded', () => {
		const source = [
			'// Traces: src/a.ts',
			'export function bare(label: string, items: Array<number>, count: number = 0, raw): boolean {',
			'\treturn Boolean(label) && items.length >= 0 && count >= 0 && Boolean(raw)',
			'}',
		].join('\n')
		const findings = scanTLASource('bounds', source)
		expect(findings).toHaveLength(4)
		expect(findings.every((finding) => finding.rule === 'unbounded')).toBe(true)
	})

	it('flags never-used, read-only, and write-only state fields including compound writes', () => {
		const source = [
			'// Traces: src/a.ts',
			'const state: { unused: boolean; readOnly: boolean; writeOnly: number; bucket: number[] } = {',
			'\tunused: false,',
			'\treadOnly: true,',
			'\twriteOnly: 0,',
			'\tbucket: [],',
			'}',
			'export function step(): void {',
			'\tstate.writeOnly += 1',
			'\tstate.bucket.push(1)',
			'}',
			'export function ok(): boolean {',
			'\treturn state.readOnly',
			'}',
		].join('\n')
		const findings = scanTLASource('dead', source)
		expect(findings.every((finding) => finding.rule === 'unused')).toBe(true)
		expect(findings.map((finding) => finding.detail)).toStrictEqual([
			'state.unused is never read or written in any action or invariant.',
			'state.readOnly is read without any action writing to it.',
			'state.writeOnly is written without any guard or invariant reading it.',
			'state.bucket is written without any guard or invariant reading it.',
		])
	})

	it('formats findings with and without counterexample traces', () => {
		const single = describeTLAFinding({
			name: 'demo',
			rule: 'violation',
			detail: 'Invariant broken.',
		})
		expect(single).toBe('demo [violation]: Invariant broken.')
		expect(
			renderTLAFindings([
				{ name: 'demo', rule: 'header', detail: 'Missing header.' },
				{
					name: 'inv',
					rule: 'violation',
					detail: 'Broken.',
					trace: ['Initial: n=0', 'Step: n=1'],
				},
			]),
		).toBe('demo [header]: Missing header.\ninv [violation]: Broken.\n  Initial: n=0\n  Step: n=1')
	})
})
