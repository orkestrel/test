import {
	parseMatrix,
	parseMatrixCheck,
	parseMatrixList,
	parseMatrixRange,
	parseMatrixValue,
} from '@src/core'
import { describe, expect, it } from 'vitest'

const SAMPLE_MATRIX = [
	'# Policies',
	'',
	'Which policy actions are allowed.',
	'',
	'## Reading',
	'',
	'- A row is one rule.',
	'',
	'## Axes',
	'',
	'| column        | part      | from                 |',
	'| ------------- | --------- | -------------------- |',
	'| policy.status | condition | Application statuses |',
	'| days          | condition | Days until expiry    |',
	'| then          | outcome   | Expected result      |',
	'',
	'## Rules',
	'',
	'| id         | policy.status  | days   | then    | effect      | scope   | message                   | why                | state     | today   |',
	'| ---------- | -------------- | ------ | ------- | ----------- | ------- | ------------------------- | ------------------ | --------- | ------- |',
	'| policies-1 | active \\| open |        | kept    |             |         |                           | Keeps open policy. | holds     |         |',
	'| policies-2 | lapsed         | < 10   | kept    |             |         |                           | Grace period.      | owed lock | blocked |',
	'| policies-3 | cancelled      |        | blocked | restriction | archive | {{ record.name }} is out. | Cannot reopen.     | holds     |         |',
	'| policies-4 | archived       | 10..20 | blocked |             |         |                           | Window check.      | out       |         |',
].join('\n')

describe('parseMatrixValue', () => {
	it('parses booleans, numbers, backticked values, quoted strings, and plain words', () => {
		expect(parseMatrixValue('')).toBeUndefined()
		expect(parseMatrixValue('   ')).toBeUndefined()
		expect(parseMatrixValue('true')).toBe(true)
		expect(parseMatrixValue('false')).toBe(false)
		expect(parseMatrixValue('42')).toBe(42)
		expect(parseMatrixValue('-3.5')).toBe(-3.5)
		expect(parseMatrixValue('`not`')).toBe('not')
		expect(parseMatrixValue('`a | b`')).toBe('a | b')
		expect(parseMatrixValue('"a | b"')).toBe('a | b')
		expect(parseMatrixValue('"outside 1..5"')).toBe('outside 1..5')
		expect(parseMatrixValue('active')).toBe('active')
	})

	it('refuses unquoted syntax delimiters and leading operator words', () => {
		expect(parseMatrixValue('a | b')).toBeUndefined()
		expect(parseMatrixValue('1..5')).toBeUndefined()
		expect(parseMatrixValue('> 5')).toBeUndefined()
		expect(parseMatrixValue('x=1')).toBeUndefined()
		expect(parseMatrixValue('not')).toBeUndefined()
		expect(parseMatrixValue('not open')).toBeUndefined()
		expect(parseMatrixValue('none a | b')).toBeUndefined()
		expect(parseMatrixValue('outside 1..5')).toBeUndefined()
		expect(parseMatrixValue('""')).toBeUndefined()
		expect(parseMatrixValue('"a"b"')).toBeUndefined()
	})
})

describe('parseMatrixList', () => {
	it('parses homogeneous barred lists and refuses single or mixed items', () => {
		expect(parseMatrixList('open | active | pending')).toStrictEqual(['open', 'active', 'pending'])
		expect(parseMatrixList('1 | 2 | 3')).toStrictEqual([1, 2, 3])
		expect(parseMatrixList('single')).toBeUndefined()
		expect(parseMatrixList('open | 2')).toBeUndefined()
		expect(parseMatrixList('open | ')).toBeUndefined()
	})
})

describe('parseMatrixRange', () => {
	it('parses ordered numeric bounds and refuses reversed or extra bounds', () => {
		expect(parseMatrixRange('5..10')).toStrictEqual([5, 10])
		expect(parseMatrixRange('5..5')).toStrictEqual([5, 5])
		expect(parseMatrixRange('10..5')).toBeUndefined()
		expect(parseMatrixRange('a..b')).toBeUndefined()
		expect(parseMatrixRange('1..2..3')).toBeUndefined()
	})
})

describe('parseMatrixCheck', () => {
	it('parses every comparison form into a typed check', () => {
		expect(parseMatrixCheck('status', '')).toBeUndefined()
		expect(parseMatrixCheck('status', 'active')).toStrictEqual({
			field: 'status',
			comparison: 'equals',
			value: 'active',
		})
		expect(parseMatrixCheck('status', '"not active"')).toStrictEqual({
			field: 'status',
			comparison: 'equals',
			value: 'not active',
		})
		expect(parseMatrixCheck('status', '`none`')).toStrictEqual({
			field: 'status',
			comparison: 'equals',
			value: 'none',
		})
		expect(parseMatrixCheck('status', 'not archived')).toStrictEqual({
			field: 'status',
			comparison: 'not',
			value: 'archived',
		})
		expect(parseMatrixCheck('status', 'open | active')).toStrictEqual({
			field: 'status',
			comparison: 'any',
			value: ['open', 'active'],
		})
		expect(parseMatrixCheck('status', 'none archived | void')).toStrictEqual({
			field: 'status',
			comparison: 'none',
			value: ['archived', 'void'],
		})
		expect(parseMatrixCheck('days', '> 5')).toStrictEqual({
			field: 'days',
			comparison: 'above',
			value: 5,
		})
		expect(parseMatrixCheck('days', '< 5')).toStrictEqual({
			field: 'days',
			comparison: 'below',
			value: 5,
		})
		expect(parseMatrixCheck('days', '>= 5')).toStrictEqual({
			field: 'days',
			comparison: 'from',
			value: 5,
		})
		expect(parseMatrixCheck('days', '<= 5')).toStrictEqual({
			field: 'days',
			comparison: 'to',
			value: 5,
		})
		expect(parseMatrixCheck('days', '5..10')).toStrictEqual({
			field: 'days',
			comparison: 'between',
			value: [5, 10],
		})
		expect(parseMatrixCheck('days', 'outside 5..10')).toStrictEqual({
			field: 'days',
			comparison: 'outside',
			value: [5, 10],
		})
		expect(parseMatrixCheck('days', '> word')).toBeUndefined()
	})
})

describe('parseMatrix', () => {
	it('parses a complete Markdown matrix document with zero findings', () => {
		const matrix = parseMatrix('policies', SAMPLE_MATRIX)

		expect(matrix.scope).toBe('policies')
		expect(matrix.question).toBe('Which policy actions are allowed.')
		expect(matrix.reading).toContain('A row is one rule.')
		expect(matrix.axes).toHaveLength(3)
		expect(matrix.rows).toHaveLength(4)
		expect(matrix.findings).toStrictEqual([])
		expect(matrix.rows[1]).toStrictEqual({
			id: 'policies-2',
			checks: [
				{ field: 'policy.status', comparison: 'equals', value: 'lapsed' },
				{ field: 'days', comparison: 'below', value: 10 },
			],
			outcomes: [{ key: 'then', value: 'kept' }],
			why: 'Grace period.',
			state: 'owed',
			unit: 'lock',
			today: 'blocked',
			section: 'Rules',
		})
		expect(matrix.rows[2]).toStrictEqual({
			id: 'policies-3',
			checks: [{ field: 'policy.status', comparison: 'equals', value: 'cancelled' }],
			outcomes: [{ key: 'then', value: 'blocked' }],
			why: 'Cannot reopen.',
			state: 'holds',
			effect: 'restriction',
			scope: 'archive',
			message: '{{ record.name }} is out.',
			section: 'Rules',
		})
	})

	it('reports structural findings for missing sections, duplicate axes, bad rows, and id faults', () => {
		const broken = [
			'# Broken',
			'',
			'## Axes',
			'',
			'| column | part      | from |',
			'| ------ | --------- | ---- |',
			'| dup    | condition | A    |',
			'| dup    | condition | B    |',
			'| bad    | extra     | here |',
			'',
			'| id      | bad | extra | out | why | state      | today |',
			'| ------- | --- | ----- | --- | --- | ---------- | ----- |',
			'| other-1 |     | val   |     |     | holds unit | same  |',
		].join('\n')

		const matrix = parseMatrix('policies', broken)
		const rules = matrix.findings.map(({ rule }) => rule)

		expect(rules).toEqual(
			expect.arrayContaining([
				'question',
				'reading',
				'axis',
				'column',
				'condition',
				'outcome',
				'state',
				'today',
				'id',
			]),
		)
		expect(matrix.findings.some((finding) => finding.id === 'dup' && finding.rule === 'axis')).toBe(
			true,
		)

		const missingTables = parseMatrix('empty', '# Empty\n\nQuestion.\n\n## Reading\n\n- Read.\n')
		expect(missingTables.findings.map(({ rule }) => rule)).toStrictEqual(['axis', 'column'])
	})
})
