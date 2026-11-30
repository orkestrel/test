import type { Matrix, MatrixAxis, MatrixCheck, MatrixValue } from './types.js'
import {
	flattenText,
	isHeadingNode,
	isParagraphNode,
	isTableNode,
	Markdown,
} from '@orkestrel/markdown'
import {
	MATRIX_AXES,
	MATRIX_BOUNDS,
	MATRIX_PARTS,
	MATRIX_READING,
	MATRIX_SIGNS,
	MATRIX_WORDS,
} from './constants.js'
import { buildMatrixFinding, buildMatrixRow, scanMatrixIds } from './helpers.js'

/**
 * Parses one Markdown table cell into a scalar boolean, finite number, or string.
 *
 * @param cell - The raw cell text.
 * @returns The parsed scalar value, or `undefined` when blank or syntactically invalid as a scalar.
 * @remarks Strips one enclosing pair of backticks or double quotes so values containing syntax
 * characters remain expressible without colliding with cell operators.
 */
export function parseMatrixValue(cell: string): MatrixValue | undefined {
	const trimmed = cell.trim()
	if (trimmed === '') return undefined
	const backtick = /^`([^`]*)`$/u.exec(trimmed)?.[1]?.trim()
	const text = backtick ?? trimmed
	if (text === '') return undefined
	if (text === 'true' || text === 'false') return text === 'true'
	if (backtick !== undefined) {
		const read = Number(text)
		return Number.isFinite(read) ? read : text
	}
	if (text.startsWith('"')) {
		const quoted = text.length > 1 && text.endsWith('"') ? text.slice(1, -1) : ''
		return quoted === '' || quoted.includes('"') ? undefined : quoted
	}
	if (MATRIX_SIGNS.some((sign) => text.includes(sign))) return undefined
	if (MATRIX_WORDS.some((word) => text === word || text.startsWith(`${word} `))) return undefined
	const read = Number(text)
	return Number.isFinite(read) ? read : text
}

/**
 * Parses a pipe-separated cell into an ordered list of uniformly typed scalar values.
 *
 * @param cell - The raw `a | b` cell text.
 * @returns The parsed list of two or more homogeneous values, or `undefined` when invalid.
 */
export function parseMatrixList(cell: string): readonly MatrixValue[] | undefined {
	const parts = cell.split('|')
	const values = parts.map((part) => parseMatrixValue(part))
	const read = values.filter((value) => value !== undefined)
	return read.length === values.length &&
		read.length > 1 &&
		read.every((value) => typeof value === typeof read[0])
		? read
		: undefined
}

/**
 * Parses an inclusive numeric range cell formatted as `low..high`.
 *
 * @param cell - The raw range text.
 * @returns The `[low, high]` pair when both bounds are finite numbers with `low <= high`, else
 * `undefined`.
 */
export function parseMatrixRange(cell: string): readonly [number, number] | undefined {
	const [low, high, ...rest] = cell.split('..').map((part) => parseMatrixValue(part))
	return rest.length === 0 && typeof low === 'number' && typeof high === 'number' && low <= high
		? [low, high]
		: undefined
}

/**
 * Parses a condition cell into a typed {@link MatrixCheck}.
 *
 * @param field - The subject column name.
 * @param cell - The condition cell text.
 * @returns The parsed check, or `undefined` when the cell is empty or malformed.
 */
export function parseMatrixCheck(field: string, cell: string): MatrixCheck | undefined {
	const text = cell.trim()
	if (text === '') return undefined
	if (text.startsWith('"') || /^`[^`]*`$/u.test(text)) {
		const quoted = parseMatrixValue(text)
		return quoted === undefined ? undefined : { field, comparison: 'equals', value: quoted }
	}
	const space = text.indexOf(' ')
	const word = space < 0 ? text : text.slice(0, space)
	const rest = space < 0 ? '' : text.slice(space + 1).trim()
	const bound = Object.hasOwn(MATRIX_BOUNDS, word) ? MATRIX_BOUNDS[word] : undefined
	if (bound !== undefined) {
		const value = parseMatrixValue(rest)
		return typeof value === 'number' ? { field, comparison: bound, value } : undefined
	}
	if (word === 'not') {
		const value = parseMatrixValue(rest)
		return value === undefined ? undefined : { field, comparison: 'not', value }
	}
	if (word === 'none') {
		const value = parseMatrixList(rest)
		return value === undefined ? undefined : { field, comparison: 'none', value }
	}
	if (word === 'outside' || text.includes('..')) {
		const value = parseMatrixRange(word === 'outside' ? rest : text)
		if (value === undefined) return undefined
		return { field, comparison: word === 'outside' ? 'outside' : 'between', value }
	}
	if (text.includes('|')) {
		const value = parseMatrixList(text)
		return value === undefined ? undefined : { field, comparison: 'any', value }
	}
	const value = parseMatrixValue(text)
	return value === undefined ? undefined : { field, comparison: 'equals', value }
}

/**
 * Parses a Markdown decision matrix document into its question, axes, rules, and parse findings.
 *
 * @param scope - The matrix identifier matching the leading prefix of every row id.
 * @param text - The Markdown source of the matrix file.
 * @returns The parsed {@link Matrix} carrying any structural findings in `findings`.
 *
 * @example
 * ```ts
 * import { parseMatrix } from '@orkestrel/test'
 *
 * const matrix = parseMatrix('lamps', [
 * 	'# Lamps',
 * 	'',
 * 	'Whether a lamp is lit.',
 * 	'',
 * 	'## Reading',
 * 	'',
 * 	'- A row is one rule.',
 * 	'',
 * 	'## Axes',
 * 	'',
 * 	'| column | part      | from          |',
 * 	'| ------ | --------- | ------------- |',
 * 	'| switch | condition | on or off     |',
 * 	'| lit    | outcome   | yes or no     |',
 * 	'',
 * 	'## Rows',
 * 	'',
 * 	'| id      | switch | lit | why         | state | today |',
 * 	'| ------- | ------ | --- | ----------- | ----- | ----- |',
 * 	'| lamps-1 | on     | yes | Switch lit. | holds |       |',
 * ].join('\n'))
 *
 * matrix.findings // []
 * matrix.rows.length // 1
 * ```
 */
export function parseMatrix(scope: string, text: string): Matrix {
	const markdown = new Markdown(text)
	const { children } = markdown.document
	const tables = children.flatMap((node, index) => {
		if (!isTableNode(node)) return []
		const heading = children.slice(0, index).findLast(isHeadingNode)
		return [
			{
				section: heading === undefined ? undefined : flattenText(heading).trim(),
				header: node.header.map((cell) =>
					flattenText({ element: 'paragraph', children: cell }).trim(),
				),
				rows: node.rows.map((row) =>
					node.header.map((_cell, col) =>
						flattenText({ element: 'paragraph', children: row[col] ?? [] }).trim(),
					),
				),
			},
		]
	})
	const declared = tables.filter(({ header }) => header.join() === MATRIX_AXES.join())
	const axes = declared.flatMap(({ rows }) =>
		rows.map(([column = '', part = '', source = '']) => ({ column, part, source })),
	)
	const validAxes = axes.flatMap(({ column, part, source }): readonly MatrixAxis[] => {
		const known = MATRIX_PARTS.find((each) => each === part)
		return known === undefined || column === '' || source === ''
			? []
			: [{ column, part: known, source }]
	})
	const seenAxes = new Set<string>()
	const kept = validAxes.filter((axis) => {
		if (seenAxes.has(axis.column)) return false
		seenAxes.add(axis.column)
		return true
	})
	const duplicateAxes = validAxes.filter(
		(axis, index) => validAxes.findIndex((other) => other.column === axis.column) !== index,
	)
	const ruled = tables.filter(({ header }) => header[0] === 'id')
	const built = ruled.flatMap(({ section, header, rows }) =>
		rows.map((cells) => buildMatrixRow(kept, header, cells, section)),
	)
	const question = markdown.find(isParagraphNode)
	const readingIndex = children.findIndex(
		(node) => isHeadingNode(node) && flattenText(node) === MATRIX_READING,
	)
	const afterReading = readingIndex < 0 ? [] : children.slice(readingIndex + 1)
	const nextHeading = afterReading.findIndex((node) => isHeadingNode(node))
	const reading = afterReading
		.slice(0, nextHeading < 0 ? afterReading.length : nextHeading)
		.map((node) => flattenText(node))
		.join('\n')
		.trim()
	return {
		scope,
		question: question === undefined ? '' : flattenText(question).trim(),
		reading,
		axes: kept,
		rows: built.map(({ row }) => row),
		findings: [
			...(question === undefined
				? [buildMatrixFinding(scope, 'question', 'the file answers nothing')]
				: []),
			...(reading === ''
				? [buildMatrixFinding(scope, 'reading', 'the file does not say how it is read')]
				: []),
			...(declared.length === 0
				? [buildMatrixFinding(scope, 'axis', 'the file declares no axes')]
				: []),
			...(ruled.length === 0
				? [buildMatrixFinding(scope, 'column', 'the file defines no rule table')]
				: []),
			...axes
				.filter(({ column }) => !kept.some((axis) => axis.column === column))
				.map(({ column }) =>
					buildMatrixFinding(
						column,
						'axis',
						'an axis names its part, condition or outcome, and where its values come from',
					),
				),
			...duplicateAxes.map(({ column }) =>
				buildMatrixFinding(column, 'axis', 'an axis is declared once'),
			),
			...built.flatMap(({ findings }) => findings),
			...scanMatrixIds(
				scope,
				built.map(({ row }) => row.id),
			),
		],
	}
}
