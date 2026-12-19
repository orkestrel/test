import type { LogicalDefinition } from '@orkestrel/reason'
import type { Matrix, MatrixCase } from '@src/core'
import { createLogicalReasoner, createReason, isLogicalDefinition } from '@orkestrel/reason'
import {
	appendMatrixConflict,
	buildMatrixDefinition,
	buildMatrixSubjects,
	buildMatrixTransitions,
	collectMatrixOwed,
	collectMatrixSamples,
	collectMatrixValues,
	describeMatrixFinding,
	dropMatrixRow,
	filterMatrixDistinct,
	filterMatrixRows,
	findMatrixWitness,
	matchesMatrixValue,
	parseMatrix,
	readMatrixCheck,
	readMatrixRow,
	renderMatrixFindings,
	renderMatrixOwed,
	replaceMatrixObserved,
	replaceMatrixOutcome,
	replaceMatrixRow,
	replaceMatrixWhy,
	requireValue,
	resolveMatrix,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixReason,
	scanMatrixSilent,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
	traceMatrix,
} from '@src/core'
import { describe, expect, it } from 'vitest'

const DOORS_MATRIX = [
	'# Doors',
	'',
	'Whether an action is kept or blocked across entry doors.',
	'',
	'## Reading',
	'',
	'- Each row checks conditions and concludes `kept`.',
	'',
	'## Axes',
	'',
	'| column | part      | from                |',
	'| ------ | --------- | ------------------- |',
	'| door   | condition | Application doors   |',
	'| score  | condition | Applicant score     |',
	'| kept   | outcome   | `yes` or `no`       |',
	'',
	'## Rules',
	'',
	'| id      | door        | score          | kept | why                         | state      | today |',
	'| ------- | ----------- | -------------- | ---- | --------------------------- | ---------- | ----- |',
	'| doors-1 | form \\| act | 10..100        | yes  | Form and act need score 10 to 100. | holds      |       |',
	'| doors-2 | form        | outside 5..100 | no   | Outside 5..100 is blocked.         | owed score | yes   |',
	'| doors-3 | assistant   |                | no   | Assistant never writes.     | holds      |       |',
	'| doors-4 | undo        |                | yes  | Undo is retired here.       | out        |       |',
].join('\n')

const CONFLICT_MATRIX = [
	'# Doors',
	'',
	'Conflict check.',
	'',
	'## Reading',
	'',
	'- Reads `kept`.',
	'',
	'## Axes',
	'',
	'| column | part      | from         |',
	'| ------ | --------- | ------------ |',
	'| door   | condition | Door name    |',
	'| score  | condition | Numeric band |',
	'| kept   | outcome   | Decision     |',
	'',
	'## Rules',
	'',
	'| id      | door        | score | kept | why       | state | today |',
	'| ------- | ----------- | ----- | ---- | --------- | ----- | ----- |',
	'| doors-1 | form \\| act | >= 10 | yes  | Allowed.  | holds |       |',
	'| doors-2 | form        | <= 12 | no   | Overlap.  | holds |       |',
].join('\n')

describe('matrix evaluation and resolution', () => {
	const matrix = parseMatrix('doors', DOORS_MATRIX)

	it('evaluates met, unmet, and unread checks consistently with numeric and list bounds', () => {
		expect(
			readMatrixCheck(
				{ field: 'door', comparison: 'any', value: ['form', 'act'] },
				{ door: 'form' },
			),
		).toBe('met')
		expect(
			readMatrixCheck(
				{ field: 'door', comparison: 'none', value: ['form', 'act'] },
				{ door: 'menu' },
			),
		).toBe('met')
		expect(
			readMatrixCheck({ field: 'score', comparison: 'outside', value: [5, 100] }, { score: 4 }),
		).toBe('met')
		expect(
			readMatrixCheck({ field: 'score', comparison: 'outside', value: [5, 100] }, { score: 5 }),
		).toBe('unmet')
		expect(readMatrixCheck({ field: 'score', comparison: 'from', value: 10 }, {})).toBe('unread')
		expect(
			readMatrixCheck({ field: 'score', comparison: 'from', value: 10 }, { score: 'ten' }),
		).toBe('unread')
		expect(
			readMatrixCheck({ field: 'door', comparison: 'equals', value: 'form' }, { door: ' form ' }),
		).toBe('unread')
	})

	it('resolves ruled and today outcomes while ignoring rows marked out', () => {
		expect(readMatrixRow(requireValue(matrix.rows[0]), { door: 'form', score: 10 })).toBe('met')
		expect(resolveMatrix(matrix, { door: 'form', score: 3 }, 'ruled')).toStrictEqual({ kept: 'no' })
		expect(resolveMatrix(matrix, { door: 'form', score: 3 }, 'today')).toStrictEqual({
			kept: 'yes',
		})
		expect(resolveMatrix(matrix, { door: 'assistant', score: 50 }, 'ruled')).toStrictEqual({
			kept: 'no',
		})
		expect(resolveMatrix(matrix, { door: 'undo', score: 50 }, 'today')).toStrictEqual({})
	})
})

describe('matrix scanners', () => {
	const matrix = parseMatrix('doors', DOORS_MATRIX)
	const conflicts = parseMatrix('doors', CONFLICT_MATRIX)

	it('detects static pairwise conflicts with witnesses and missing-row/disagreeing-case faults', () => {
		expect(scanMatrix(matrix)).toStrictEqual([])
		const findings = scanMatrix(conflicts)
		expect(findings.map(describeMatrixFinding)).toStrictEqual([
			'doors-1: conflict, doors-2 conflicts on kept (yes vs no) at {"door":"form","score":10} (ruled)',
			'doors-1: conflict, doors-2 conflicts on kept (yes vs no) at {"door":"form","score":10} (today)',
		])
		expect(
			findMatrixWitness(requireValue(conflicts.rows[0]), requireValue(conflicts.rows[1])),
		).toStrictEqual({ door: 'form', score: 10 })

		const fractional = parseMatrix(
			'band',
			[
				'# Band',
				'',
				'Fractional numeric witness check.',
				'',
				'## Reading',
				'',
				'- Checks score.',
				'',
				'## Axes',
				'',
				'| column | part      | from  |',
				'| ------ | --------- | ----- |',
				'| score  | condition | Score |',
				'| kept   | outcome   | Kept  |',
				'',
				'## Rows',
				'',
				'| id     | score | kept | why | state | today |',
				'| ------ | ----- | ---- | --- | ----- | ----- |',
				'| band-1 | > 0   | yes  | A.  | holds |       |',
				'| band-2 | < 1   | no   | B.  | holds |       |',
			].join('\n'),
		)
		expect(
			findMatrixWitness(requireValue(fractional.rows[0]), requireValue(fractional.rows[1])),
		).toStrictEqual({ score: 0.5 })
		expect(
			matchesMatrixValue({ field: 'door', comparison: 'none', value: ['form', 'act'] }, 5),
		).toBe(false)
		expect(
			collectMatrixSamples([{ field: 'door', comparison: 'equals', value: '__matrix_other__' }]),
		).toContain('__matrix_other_alt__')

		const passingCases = [
			{ label: 'high-form', subject: { door: 'form', score: 12 }, observed: { kept: 'yes' } },
			{ label: 'low-form', subject: { door: 'form', score: 3 }, observed: { kept: 'yes' } },
			{ label: 'assistant', subject: { door: 'assistant', score: 12 }, observed: { kept: 'no' } },
		]
		expect(scanMatrixCases(matrix, passingCases, 'today')).toStrictEqual([])
		expect(scanMatrixCases(matrix, passingCases, 'ruled').map(({ id }) => id)).toStrictEqual([
			'doors-2',
		])
		expect(
			scanMatrixCases(
				matrix,
				[{ label: 'uncovered', subject: { door: 'menu', score: 12 }, observed: { kept: 'yes' } }],
				'today',
			).map(({ rule }) => rule),
		).toStrictEqual(['outcome'])
		expect(
			scanMatrixCases(
				matrix,
				[{ label: 'partial', subject: { door: 'form' }, observed: { kept: 'yes' } }],
				'today',
			),
		).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: 'doors-1',
					rule: 'condition',
					detail: 'partial: unread field score',
				}),
			]),
		)
	})

	it('flags silent subjects, idle active rows, unlisted values, and ungrounded prose', () => {
		const subjects = [
			{ door: 'form', score: 10 },
			{ door: 'form', score: 2 },
			{ door: 'assistant', score: 50 },
		]
		expect(scanMatrixSilent(matrix, subjects, 'kept', 'today')).toStrictEqual([])
		expect(scanMatrixSilent(matrix, [{ door: 'menu', score: 50 }], 'kept', 'today')).toHaveLength(1)

		expect(scanMatrixIdle(matrix, subjects, 'today')).toStrictEqual([])
		expect(
			scanMatrixIdle(matrix, [{ door: 'assistant', score: 50 }], 'today').map(({ id }) => id),
		).toStrictEqual(['doors-1', 'doors-2'])

		expect(collectMatrixValues(matrix, 'door')).toStrictEqual(['form', 'act', 'assistant', 'undo'])
		expect(scanMatrixUnlisted(matrix, 'door', ['form', 'act', 'assistant'])).toStrictEqual([])
		expect(scanMatrixUnlisted(matrix, 'door', ['form', 'batch']).map(({ id }) => id)).toStrictEqual(
			['batch'],
		)

		expect(scanMatrixSpoken(matrix, [[/\bscore\b/iu, ['score']]])).toStrictEqual([])
		expect(
			scanMatrixSpoken(matrix, [[/\bassistant\b/iu, ['role']]]).map(({ id }) => id),
		).toStrictEqual(['doors-3'])
	})

	it('groups owed rows, deduplicates cases, and verifies live @orkestrel/reason parity', () => {
		const owed = collectMatrixOwed([matrix])
		expect(owed).toStrictEqual([{ unit: 'score', ids: ['doors-2'] }])
		expect(renderMatrixOwed(owed)).toBe('owed score: 1 rows, doors-2')

		expect(
			filterMatrixDistinct([
				{ label: 'a', subject: { door: 'form', score: 10 }, observed: { kept: 'yes' } },
				{ label: 'b', subject: { score: 10, door: 'form' }, observed: { kept: 'yes' } },
				{ label: 'c', subject: { door: 'act', score: 10 }, observed: { kept: 'yes' } },
			]).map(({ label }) => label),
		).toStrictEqual(['a', 'c'])

		const definition: LogicalDefinition = buildMatrixDefinition(matrix, 'ruled')
		expect(isLogicalDefinition(definition)).toBe(true)

		const engine = createReason({ reasoners: [createLogicalReasoner()] })
		expect(engine.validate(definition).valid).toBe(true)
		expect(
			scanMatrixReason(
				matrix,
				[
					{ door: 'form', score: 10 },
					{ door: 'form', score: 4 },
					{ door: 'form', score: 5 },
					{ door: 'assistant', score: 10 },
					{ door: 'menu', score: 10 },
				],
				engine,
				'ruled',
			),
		).toStrictEqual([])

		const mismatched: Matrix = {
			...matrix,
			rows: [
				{
					...requireValue(matrix.rows[0]),
					checks: [{ field: 'score', comparison: 'between', value: 'invalid' }],
				},
			],
		}
		expect(scanMatrixReason(mismatched, [{ score: 10 }], engine, 'ruled')).toHaveLength(1)
	})

	it('traces matching rows, models state transitions, and renders grouped findings', () => {
		const trace = traceMatrix(matrix, { door: 'form', score: 3 }, 'ruled')
		expect(trace.matched).toStrictEqual([
			{
				id: 'doors-2',
				section: 'Rules',
				why: 'Outside 5..100 is blocked.',
				outcomes: [{ key: 'kept', value: 'no' }],
			},
		])
		expect(trace.outcomes).toStrictEqual({ kept: 'no' })
		expect(trace.conflicts).toStrictEqual([])
		expect(traceMatrix(matrix, { door: 'form' }, 'ruled').unread).toStrictEqual([
			{ id: 'doors-1', fields: ['score'] },
			{ id: 'doors-2', fields: ['score'] },
		])

		const fsm = parseMatrix(
			'job',
			[
				'# Job',
				'',
				'State transitions for one job lifecycle.',
				'',
				'## Reading',
				'',
				'- Every `(from, event)` cell concludes `to`.',
				'',
				'## Axes',
				'',
				'| column | part      | from            |',
				'| ------ | --------- | --------------- |',
				'| from   | condition | Current status  |',
				'| event  | condition | Triggering event|',
				'| to     | outcome   | Next status     |',
				'',
				'## Transitions',
				'',
				'| id    | from           | event  | to      | why                        | state | today |',
				'| ----- | -------------- | ------ | ------- | -------------------------- | ----- | ----- |',
				'| job-1 | idle           | start  | running | Idle starts work.          | holds |       |',
				'| job-2 | idle           | cancel | done    | Idle can cancel directly.  | holds |       |',
				'| job-3 | running        | finish | done    | Running completes cleanly. | holds |       |',
				'| job-4 | running \\| done | cancel | done   | Cancels running or done.   | holds |       |',
				'| job-5 | done           | start \\| finish | done | Done absorbs further events. | holds |     |',
				'| job-6 | running        | start  | running | Start during run is no-op. | holds |       |',
				'| job-7 | idle           | finish | idle    | Finish when idle is no-op. | holds |       |',
			].join('\n'),
		)
		const model = {
			states: ['idle', 'running', 'done'],
			events: ['start', 'finish', 'cancel'],
			initial: ['idle'],
			terminal: ['done'],
		}
		expect(scanMatrixTransitions(fsm, model)).toStrictEqual([])

		const unreachable = scanMatrixTransitions(fsm, {
			...model,
			states: ['idle', 'running', 'done', 'orphan'],
		})
		expect(unreachable.some((finding) => finding.id === 'orphan')).toBe(true)

		const brokenFsm = parseMatrix(
			'job',
			[
				'# Job',
				'',
				'Faulty transitions.',
				'',
				'## Reading',
				'',
				'- Every cell concludes `to`.',
				'',
				'## Axes',
				'',
				'| column | part      | from       |',
				'| ------ | --------- | ---------- |',
				'| from   | condition | Current    |',
				'| event  | condition | Event      |',
				'| to     | outcome   | Target     |',
				'',
				'## Transitions',
				'',
				'| id    | from | event | to      | why                  | state | today |',
				'| ----- | ---- | ----- | ------- | -------------------- | ----- | ----- |',
				'| job-1 | idle | go    | stuck   | Moves to sink state. | holds |       |',
				'| job-2 | done | go    | idle    | Terminal exits.      | holds |       |',
				'| job-3 | idle | halt  | ghost   | Undeclared state.    | holds |       |',
			].join('\n'),
		)
		const faultDetails = scanMatrixTransitions(brokenFsm, {
			states: ['idle', 'stuck', 'done'],
			events: ['go', 'halt'],
			initial: ['idle'],
			terminal: ['done'],
		}).map(describeMatrixFinding)
		expect(faultDetails).toEqual(
			expect.arrayContaining([
				expect.stringContaining('missing transition cell'),
				expect.stringContaining('terminal state transitions to idle'),
				expect.stringContaining('undeclared target state ghost'),
				expect.stringContaining('reachable non-terminal state has no outgoing exit'),
			]),
		)

		expect(renderMatrixFindings([])).toBe('')
		expect(
			renderMatrixFindings([
				{ id: 'job-1', rule: 'transition', detail: 'sink state' },
				{ id: 'doors-1', rule: 'conflict', detail: 'overlap' },
			]),
		).toBe('[conflict] (1)\n- doors-1: overlap\n\n[transition] (1)\n- job-1: sink state')
	})

	it('drops a named row cleanly and throws when the identifier is absent', () => {
		const original = matrix.rows.length
		const pruned = dropMatrixRow(matrix, 'doors-2')

		expect(matrix.rows).toHaveLength(original)
		expect(pruned.rows.map((row) => row.id)).toStrictEqual(['doors-1', 'doors-3', 'doors-4'])
		expect(() => dropMatrixRow(matrix, 'doors-404')).toThrow('Missing matrix row: doors-404')
	})

	it('replaces one named row with a transform without mutating other rows', () => {
		const updated = replaceMatrixRow(matrix, 'doors-1', (row) => ({
			...row,
			state: 'out',
		}))

		expect(requireValue(matrix.rows[0]).state).toBe('holds')
		expect(requireValue(updated.rows[0]).state).toBe('out')
		expect(requireValue(updated.rows[1])).toStrictEqual(requireValue(matrix.rows[1]))
		expect(() => replaceMatrixRow(matrix, 'doors-404', (row) => row)).toThrow(
			'Missing matrix row: doors-404',
		)
	})

	it('replaces existing outcomes, appends new outcome keys, and catches planted targets', () => {
		const updatedExisting = replaceMatrixOutcome(matrix, 'doors-1', 'kept', 'no')
		expect(requireValue(updatedExisting.rows[0]).outcomes).toStrictEqual([
			{ key: 'kept', value: 'no' },
		])
		expect(requireValue(matrix.rows[0]).outcomes).toStrictEqual([{ key: 'kept', value: 'yes' }])

		const appendedNew = replaceMatrixOutcome(matrix, 'doors-1', 'tier', 'blocked')
		expect(requireValue(appendedNew.rows[0]).outcomes).toStrictEqual([
			{ key: 'kept', value: 'yes' },
			{ key: 'tier', value: 'blocked' },
		])

		const fsm = parseMatrix(
			'job',
			[
				'# Job',
				'',
				'Transitions.',
				'',
				'## Reading',
				'',
				'- Each cell concludes `to`.',
				'',
				'## Axes',
				'',
				'| column | part      | from    |',
				'| ------ | --------- | ------- |',
				'| from   | condition | Prior   |',
				'| event  | condition | Action  |',
				'| to     | outcome   | Next    |',
				'',
				'## Transitions',
				'',
				'| id    | from | event | to   | why          | state | today |',
				'| ----- | ---- | ----- | ---- | ------------ | ----- | ----- |',
				'| job-1 | idle | start | done | Starts job.  | holds |       |',
				'| job-2 | done | start | done | Absorbs.     | holds |       |',
			].join('\n'),
		)
		const badTarget = replaceMatrixOutcome(fsm, 'job-2', 'to', 'idle')
		expect(
			scanMatrixTransitions(badTarget, {
				states: ['idle', 'done'],
				events: ['start'],
				initial: ['idle'],
				terminal: ['done'],
			}).some((finding) => finding.detail.includes('terminal state transitions to idle')),
		).toBe(true)

		expect(() => replaceMatrixOutcome(matrix, 'doors-404', 'kept', 'no')).toThrow(
			'Missing matrix row: doors-404',
		)
	})

	it('replaces a row rationale and exposes ungrounded prose through scanMatrixSpoken', () => {
		const reworded = replaceMatrixWhy(matrix, 'doors-3', 'Score below threshold.')

		expect(requireValue(matrix.rows[2]).why).toBe('Assistant never writes.')
		expect(requireValue(reworded.rows[2]).why).toBe('Score below threshold.')
		expect(scanMatrixSpoken(reworded, [[/\bscore\b/iu, ['score']]])).toStrictEqual([
			{ id: 'doors-3', rule: 'condition', detail: 'speaks of Score with no score check' },
		])
		expect(() => replaceMatrixWhy(matrix, 'doors-404', 'Updated.')).toThrow(
			'Missing matrix row: doors-404',
		)
	})

	it('appends conflicting rows with default or explicit ids and flags conflicts', () => {
		const defaultConflict = appendMatrixConflict(matrix, 'doors-1', 'kept', 'no')
		expect(defaultConflict.rows).toHaveLength(matrix.rows.length + 1)
		expect(requireValue(defaultConflict.rows.at(-1)).id).toBe('doors-999')
		expect(
			scanMatrix(defaultConflict).some(
				(finding) => finding.id === 'doors-1' && finding.rule === 'conflict',
			),
		).toBe(true)

		const customConflict = appendMatrixConflict(matrix, 'doors-1', 'note', 'override', 'doors-91')
		expect(requireValue(customConflict.rows.at(-1)).id).toBe('doors-91')
		expect(requireValue(customConflict.rows.at(-1)).outcomes).toStrictEqual([
			{ key: 'kept', value: 'yes' },
			{ key: 'note', value: 'override' },
		])

		expect(() => appendMatrixConflict(matrix, 'doors-404', 'kept', 'no')).toThrow(
			'Missing matrix row: doors-404',
		)
	})

	it('builds ordered Cartesian subject combinations and handles empty boundaries', () => {
		expect(
			buildMatrixSubjects({
				door: ['form', 'act'],
				active: [true, false],
			}),
		).toStrictEqual([
			{ door: 'form', active: true },
			{ door: 'form', active: false },
			{ door: 'act', active: true },
			{ door: 'act', active: false },
		])
		expect(buildMatrixSubjects({ only: ['single'] })).toStrictEqual([{ only: 'single' }])
		expect(buildMatrixSubjects({})).toStrictEqual([{}])
		expect(buildMatrixSubjects({ door: ['form'], empty: [] })).toStrictEqual([])
	})

	it('filters matrix rows without mutating the source matrix', () => {
		const kept = filterMatrixRows(matrix, (row) => row.state === 'holds')

		expect(matrix.rows).toHaveLength(4)
		expect(kept.rows.map((row) => row.id)).toStrictEqual(['doors-1', 'doors-3'])
		expect(filterMatrixRows(matrix, () => false).rows).toStrictEqual([])
	})

	it('treats declared axes named effect, scope, or message as conditions instead of fixed metadata', () => {
		const declared = parseMatrix(
			'meta',
			[
				'# Meta',
				'',
				'Whether declared axes sharing fixed column names evaluate cleanly.',
				'',
				'## Reading',
				'',
				'- Each row matches declared conditions.',
				'',
				'## Axes',
				'',
				'| column  | part      | from                 |',
				'| ------- | --------- | -------------------- |',
				'| effect  | condition | Boolean effect flag  |',
				'| scope   | condition | Boolean scope flag   |',
				'| message | condition | Boolean message flag |',
				'| valid   | outcome   | `yes` or `no`        |',
				'',
				'## Rules',
				'',
				'| id     | effect | scope | message | valid | why             | state | today |',
				'| ------ | ------ | ----- | ------- | ----- | --------------- | ----- | ----- |',
				'| meta-1 | true   | false | true    | yes   | Treated as axis. | holds |       |',
			].join('\n'),
		)
		expect(scanMatrix(declared)).toStrictEqual([])
		expect(
			resolveMatrix(declared, { effect: true, scope: false, message: true }, 'ruled'),
		).toStrictEqual({ valid: 'yes' })
	})
})

const LAMP_MATRIX = [
	'# Lamp',
	'',
	'Transitions of a lamp.',
	'',
	'## Reading',
	'',
	'- Each cell concludes `to`.',
	'',
	'## Axes',
	'',
	'| column | part      | from   |',
	'| ------ | --------- | ------ |',
	'| from   | condition | Prior  |',
	'| event  | condition | Action |',
	'| to     | outcome   | Next   |',
	'',
	'## Transitions',
	'',
	'| id     | from | event  | to  | why        | state        | today |',
	'| ------ | ---- | ------ | --- | ---------- | ------------ | ----- |',
	'| lamp-1 | off  | toggle | on  | Lights.    | holds        |       |',
	'| lamp-2 | on   | toggle | off | Dims.      | holds        |       |',
	'| lamp-3 | off  | reset  | off | Stays off. | holds        |       |',
	'| lamp-4 | on   | reset  | off | Dims.      | owed target  | on    |',
].join('\n')

describe('buildMatrixTransitions', () => {
	const matrix = parseMatrix('lamp', LAMP_MATRIX)
	const states = ['off', 'on'] as const
	const events = ['toggle', 'reset'] as const

	it('builds one named row per state and event pair with states outer and events inner', () => {
		const rows = buildMatrixTransitions(matrix, states, events, 'ruled')

		expect(rows.map((row) => row.name)).toStrictEqual([
			'off --(toggle)--> on',
			'off --(reset)--> off',
			'on --(toggle)--> off',
			'on --(reset)--> off',
		])
		expect(rows[0]).toStrictEqual({
			name: 'off --(toggle)--> on',
			from: 'off',
			event: 'toggle',
			to: 'on',
		})
	})

	it('reads the ruled target at time ruled and the active target at time today', () => {
		const ruled = buildMatrixTransitions(matrix, states, events, 'ruled')
		const today = buildMatrixTransitions(matrix, states, events, 'today')

		expect(ruled.find((row) => row.from === 'on' && row.event === 'reset')?.to).toBe('off')
		expect(today.find((row) => row.from === 'on' && row.event === 'reset')?.to).toBe('on')
		expect(today.filter((row) => row.from === 'off').map((row) => row.to)).toStrictEqual(
			ruled.filter((row) => row.from === 'off').map((row) => row.to),
		)
	})

	it('throws one message naming every pair whose target is absent or unlisted', () => {
		const planted = replaceMatrixOutcome(dropMatrixRow(matrix, 'lamp-3'), 'lamp-1', 'to', 'broken')

		expect(() => buildMatrixTransitions(planted, states, events, 'ruled')).toThrow(
			'Matrix "lamp" resolves outcome `to` outside the listed states in 2 of 4 cells: (from="off", event="toggle") -> "broken"; (from="off", event="reset") -> no value. Expected one of ["off","on"].',
		)
	})

	it('throws for a single unlisted cell and names only that cell', () => {
		const planted = replaceMatrixOutcome(matrix, 'lamp-1', 'to', 'broken')

		expect(() => buildMatrixTransitions(planted, states, events, 'ruled')).toThrow(
			'in 1 of 4 cells: (from="off", event="toggle") -> "broken".',
		)
	})

	it('returns an empty table when no state or no event is listed', () => {
		expect(buildMatrixTransitions(matrix, [], events, 'ruled')).toStrictEqual([])
		expect(buildMatrixTransitions(matrix, states, [], 'ruled')).toStrictEqual([])
	})
})

describe('replaceMatrixObserved', () => {
	const entry: MatrixCase = {
		label: 'off --(toggle)--> on',
		subject: { from: 'off', event: 'toggle' },
		observed: { to: 'on', outcome: 'ok' },
	}

	it('overwrites one observed value and keeps the label, subject, and other observed keys', () => {
		const replaced = replaceMatrixObserved(entry, 'to', 'off')

		expect(replaced).toStrictEqual({
			label: 'off --(toggle)--> on',
			subject: { from: 'off', event: 'toggle' },
			observed: { to: 'off', outcome: 'ok' },
		})
	})

	it('adds an observed key the source case lacks', () => {
		expect(replaceMatrixObserved(entry, 'count', 2).observed).toStrictEqual({
			to: 'on',
			outcome: 'ok',
			count: 2,
		})
	})

	it('leaves the source case unchanged', () => {
		replaceMatrixObserved(entry, 'to', 'off')

		expect(entry.observed).toStrictEqual({ to: 'on', outcome: 'ok' })
	})

	it('makes the clone fail the matrix check the source case passes', () => {
		const matrix = parseMatrix('lamp', LAMP_MATRIX)
		const match: MatrixCase = { subject: { from: 'off', event: 'toggle' }, observed: { to: 'on' } }

		expect(scanMatrixCases(matrix, [match])).toStrictEqual([])
		expect(scanMatrixCases(matrix, [replaceMatrixObserved(match, 'to', 'broken')])).toHaveLength(1)
	})
})
