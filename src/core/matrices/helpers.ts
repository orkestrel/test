import type { StateTransition } from '../types.js'
import type {
	Matrix,
	MatrixAtom,
	MatrixAxis,
	MatrixCase,
	MatrixCheck,
	MatrixDefinition,
	MatrixDefinitionRule,
	MatrixFinding,
	MatrixOutcome,
	MatrixOwed,
	MatrixReasonEngine,
	MatrixRow,
	MatrixRule,
	MatrixSubject,
	MatrixTime,
	MatrixTrace,
	MatrixTraceConflict,
	MatrixTraceRow,
	MatrixTraceUnread,
	MatrixTransitionOptions,
	MatrixValue,
	MatrixVerdict,
} from './types.js'
import { canonicalStringify } from '@orkestrel/contract'
import { MATRIX_EFFECTS, MATRIX_FIXED, MATRIX_STATES } from './constants.js'
import { parseMatrixCheck, parseMatrixValue } from './parsers.js'

/**
 * Constructs one {@link MatrixFinding} record.
 *
 * @param id - The row id, column name, or scope the finding applies to.
 * @param rule - The structural or behavioral rule violated.
 * @param detail - The diagnostic explanation.
 * @returns The finding record.
 */
export function buildMatrixFinding(id: string, rule: MatrixRule, detail: string): MatrixFinding {
	return { id, rule, detail }
}

/**
 * Checks that every row identifier uses `<scope>-<n>` with a safe integer suffix and appears once.
 *
 * @param scope - The matrix scope prefix.
 * @param ids - The row identifiers in table order.
 * @returns Structural findings for malformed or repeated identifiers.
 */
export function scanMatrixIds(scope: string, ids: readonly string[]): readonly MatrixFinding[] {
	const pattern = new RegExp(`^${scope.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}-\\d+$`, 'u')
	const seen = new Set<string>()
	return ids.flatMap((id) => {
		const repeated = seen.has(id)
		seen.add(id)
		return [
			...(pattern.test(id) && Number.isSafeInteger(Number(id.slice(scope.length + 1)))
				? []
				: [buildMatrixFinding(id, 'id', `an id is ${scope} and a number`)]),
			...(repeated ? [buildMatrixFinding(id, 'id', 'an id is used once')] : []),
		]
	})
}

/**
 * Parses and validates one rule row from a matrix table against declared axes.
 *
 * @param axes - The valid axes declared in the matrix.
 * @param header - The table header column names.
 * @param cells - The cell strings for one row in header order.
 * @param section - Optional nearest section heading grouping the table.
 * @returns The parsed {@link MatrixRow} and any row-level structural findings.
 */
export function buildMatrixRow(
	axes: readonly MatrixAxis[],
	header: readonly string[],
	cells: readonly string[],
	section?: string,
): { readonly row: MatrixRow; readonly findings: readonly MatrixFinding[] } {
	const held = new Map(header.map((column, index) => [column, cells[index] ?? '']))
	const id = held.get('id') ?? ''
	const conditions = axes.filter(
		(axis) => axis.part === 'condition' && (held.get(axis.column) ?? '') !== '',
	)
	const concluded = axes.filter(
		(axis) => axis.part === 'outcome' && (held.get(axis.column) ?? '') !== '',
	)
	const checks = conditions.flatMap(
		(axis) => parseMatrixCheck(axis.column, held.get(axis.column) ?? '') ?? [],
	)
	const outcomes = concluded.flatMap((axis): readonly MatrixOutcome[] => {
		const value = parseMatrixValue(held.get(axis.column) ?? '')
		return value === undefined || value === false ? [] : [{ key: axis.column, value }]
	})
	const declared = new Set(axes.map((axis) => axis.column))
	const said = held.get('state') ?? ''
	const [word = '', unit, ...rest] = said === '' ? [] : said.split(' ')
	const state = MATRIX_STATES.find((each) => each === word)
	const today = parseMatrixValue(held.get('today') ?? '')
	const effect = declared.has('effect') ? '' : (held.get('effect') ?? '')
	const scope = declared.has('scope') ? '' : (held.get('scope') ?? '')
	const message = declared.has('message') ? '' : (held.get('message') ?? '')
	const row: MatrixRow = {
		id,
		checks,
		outcomes,
		why: held.get('why') ?? '',
		state: state ?? 'out',
		...(unit === undefined ? {} : { unit }),
		...(today === undefined ? {} : { today }),
		...(effect === '' ? {} : { effect, scope, message }),
		...(section === undefined || section === '' ? {} : { section }),
	}
	const unknown = header.filter(
		(column) => !MATRIX_FIXED.includes(column) && !axes.some((axis) => axis.column === column),
	)
	const faults: ReadonlyArray<readonly [MatrixRule, boolean, string]> = [
		['column', unknown.length > 0, `no axis declares ${unknown.join(', ')}`],
		['condition', checks.length === 0, 'a row reads at least one condition'],
		['cell', checks.length < conditions.length, 'a condition holds one check'],
		['cell', outcomes.length < concluded.length, 'an outcome is one value, never false'],
		['outcome', outcomes.length === 0 && effect === '', 'a row concludes something'],
		[
			'state',
			state === undefined ||
				rest.length > 0 ||
				(state === 'owed') !== (unit !== undefined && unit !== '') ||
				row.why === '',
			'a state is holds, owed and its unit, or out, and says why',
		],
		[
			'today',
			(row.today !== undefined && state !== 'owed') ||
				(state === 'owed' && outcomes.length !== 1) ||
				(state === 'owed' &&
					message === '' &&
					outcomes.some((outcome) => outcome.value === row.today)),
			'an owed row concludes one thing, and today something else, nothing, or the same in other words',
		],
		[
			'outcome',
			effect !== '' && (!MATRIX_EFFECTS.includes(effect) || scope === '' || message === ''),
			'an effect is a restriction, a referral, or a condition, with its scope and its message',
		],
	]
	return {
		row,
		findings: faults.flatMap(([rule, failed, detail]) =>
			failed ? [buildMatrixFinding(id, rule, detail)] : [],
		),
	}
}

/**
 * Formats one {@link MatrixFinding} into a compact `id: rule, detail` string.
 *
 * @param finding - The finding to render.
 * @returns The formatted single-line summary.
 */
export function describeMatrixFinding(finding: MatrixFinding): string {
	return `${finding.id}: ${finding.rule}, ${finding.detail}`
}

/**
 * Evaluates whether a scalar value satisfies one {@link MatrixCheck}.
 *
 * @param check - The condition check.
 * @param held - The scalar subject value to test.
 * @returns `true` if `held` satisfies the check; `false` otherwise.
 */
export function matchesMatrixValue(check: MatrixCheck, held: MatrixValue): boolean {
	const values = [check.value].flat()
	const [first, second] = values
	switch (check.comparison) {
		case 'equals':
			return typeof held === typeof first && held === first
		case 'not':
			return typeof held === typeof first && held !== first
		case 'any':
			return values.includes(held)
		case 'none':
			return values.every((value) => typeof value === typeof held) && !values.includes(held)
		case 'above':
			return typeof held === 'number' && typeof first === 'number' && held > first
		case 'below':
			return typeof held === 'number' && typeof first === 'number' && held < first
		case 'from':
			return typeof held === 'number' && typeof first === 'number' && held >= first
		case 'to':
			return typeof held === 'number' && typeof first === 'number' && held <= first
		case 'between':
			return (
				typeof held === 'number' &&
				typeof first === 'number' &&
				typeof second === 'number' &&
				held >= first &&
				held <= second
			)
		case 'outside':
			return (
				typeof held === 'number' &&
				typeof first === 'number' &&
				typeof second === 'number' &&
				(held < first || held > second)
			)
	}
}

/**
 * Evaluates one {@link MatrixCheck} against a {@link MatrixSubject} using three-valued semantics.
 *
 * @param check - The condition check.
 * @param subject - The flat subject record.
 * @returns `'met'`, `'unmet'`, or `'unread'` when the field is missing or incompatible with the
 * comparison operator.
 */
export function readMatrixCheck(check: MatrixCheck, subject: MatrixSubject): MatrixVerdict {
	const held = Object.hasOwn(subject, check.field) ? subject[check.field] : undefined
	if (held === undefined) return 'unread'
	if (typeof held === 'number' && !Number.isFinite(held)) return 'unread'
	if (typeof held === 'string' && (held.trim() === '' || held !== held.trim())) return 'unread'
	const values = [check.value].flat()
	const [first] = values
	const numeric =
		check.comparison === 'above' ||
		check.comparison === 'below' ||
		check.comparison === 'from' ||
		check.comparison === 'to' ||
		check.comparison === 'between' ||
		check.comparison === 'outside'
	if (numeric) {
		if (typeof held !== 'number' || typeof first !== 'number') return 'unread'
		return matchesMatrixValue(check, held) ? 'met' : 'unmet'
	}
	if (check.comparison === 'equals' || check.comparison === 'not') {
		if (typeof held !== typeof first) return 'unread'
		return matchesMatrixValue(check, held) ? 'met' : 'unmet'
	}
	if (values.includes(held)) return check.comparison === 'any' ? 'met' : 'unmet'
	if (values.some((value) => typeof value !== typeof held)) return 'unread'
	return check.comparison === 'any' ? 'unmet' : 'met'
}

/**
 * Evaluates all checks of a {@link MatrixRow} under strong Kleene conjunction.
 *
 * @param row - The matrix row.
 * @param subject - The subject record.
 * @returns `'unmet'` if any check fails, `'unread'` if none fails and any is unread, or `'met'`.
 */
export function readMatrixRow(row: MatrixRow, subject: MatrixSubject): MatrixVerdict {
	const read = row.checks.map((check) => readMatrixCheck(check, subject))
	if (read.includes('unmet')) return 'unmet'
	return read.includes('unread') ? 'unread' : 'met'
}

/**
 * Returns the active outcomes of one row for the requested {@link MatrixTime} view.
 *
 * @param row - The matrix row.
 * @param time - `'ruled'` for target rules or `'today'` for current implementation behavior.
 * @returns The active outcomes, or empty when the row is inactive or unassigned for `time`.
 */
export function collectMatrixOutcomes(row: MatrixRow, time: MatrixTime): readonly MatrixOutcome[] {
	if (row.state === 'out') return []
	if (row.state === 'holds' || time === 'ruled') return row.outcomes
	const { today } = row
	return today === undefined ? [] : row.outcomes.map(({ key }) => ({ key, value: today }))
}

/**
 * Resolves the combined outcomes of every row matching a subject at the selected {@link MatrixTime}.
 *
 * @param matrix - The parsed matrix.
 * @param subject - The subject record.
 * @param time - Whether to resolve `'ruled'` target rules or `'today'` active rules.
 * @returns A readonly record mapping each concluded outcome key to its resolved value.
 */
export function resolveMatrix(
	matrix: Matrix,
	subject: MatrixSubject,
	time: MatrixTime,
): Readonly<Record<string, MatrixValue>> {
	return Object.fromEntries(
		matrix.rows
			.filter((row) => readMatrixRow(row, subject) === 'met')
			.flatMap((row) =>
				collectMatrixOutcomes(row, time).map(({ key, value }) => [key, value] as const),
			),
	)
}

/**
 * Generates representative boundary and midpoint sample values covering a set of {@link MatrixCheck}
 * objects.
 *
 * @param checks - The condition checks to draw samples from.
 * @returns Deduplicated scalar witness candidates spanning named values, fractional numeric
 * midpoints, outer bounds, boolean complements, and collision-free fallback strings.
 */
export function collectMatrixSamples(checks: readonly MatrixCheck[]): readonly MatrixValue[] {
	const named = checks.flatMap((check) => [check.value].flat())
	const numbers = [
		...new Set(named.filter((value): value is number => typeof value === 'number')),
	].toSorted((left, right) => left - right)
	const midpoints = numbers.slice(1).map((value, index) => {
		const previous = numbers[index]
		return previous === undefined ? value : (previous + value) / 2
	})
	const lowest = numbers[0]
	const highest = numbers[numbers.length - 1]
	const outer = lowest === undefined || highest === undefined ? [] : [lowest - 1, highest + 1]
	const otherString = named.some((value) => typeof value === 'string')
		? [
				['__matrix_other__', '__matrix_other_alt__', '__matrix_other_2__'].find(
					(candidate) => !named.includes(candidate),
				) ?? `__matrix_other_${String(named.length)}__`,
			]
		: []
	return [
		...new Set([
			...named,
			...named.flatMap((value) => (typeof value === 'boolean' ? [!value] : [])),
			...midpoints,
			...outer,
			...otherString,
		]),
	]
}

/**
 * Finds a concrete witness subject satisfying both matrix rows simultaneously, if one exists.
 *
 * @param left - The first matrix row.
 * @param right - The second matrix row.
 * @returns A shared {@link MatrixSubject} satisfying every check in both rows, or `undefined`.
 */
export function findMatrixWitness(left: MatrixRow, right: MatrixRow): MatrixSubject | undefined {
	const both = [...left.checks, ...right.checks]
	const fields = [...new Set(both.map((check) => check.field))]
	const entries = fields.flatMap((field): ReadonlyArray<readonly [string, MatrixValue]> => {
		const checks = both.filter((check) => check.field === field)
		const witness = collectMatrixSamples(checks).find((value) =>
			checks.every((check) => matchesMatrixValue(check, value)),
		)
		return witness === undefined ? [] : [[field, witness]]
	})
	return entries.length === fields.length ? Object.fromEntries(entries) : undefined
}

/**
 * Tests whether two matrix rows can both match at least one shared subject.
 *
 * @param left - The first matrix row.
 * @param right - The second matrix row.
 * @returns `true` when every shared condition field admits a common witness value.
 */
export function matchesMatrixBoth(left: MatrixRow, right: MatrixRow): boolean {
	return findMatrixWitness(left, right) !== undefined
}

/**
 * Finds pairs of rows that can match the same subject while concluding different values for a key.
 *
 * @param rows - The matrix rows to inspect.
 * @param time - Whether to inspect `'ruled'` or `'today'` outcomes.
 * @returns Conflict findings naming disagreeing keys, values, and a shared witness subject.
 */
export function scanMatrixConflicts(
	rows: readonly MatrixRow[],
	time: MatrixTime,
): readonly MatrixFinding[] {
	const resolved = rows.map((row) => collectMatrixOutcomes(row, time))
	return rows.flatMap((left, index) => {
		const said = resolved[index] ?? []
		if (said.length === 0) return []
		return rows.slice(index + 1).flatMap((right, offset): readonly MatrixFinding[] => {
			const otherOutcomes = resolved[index + 1 + offset] ?? []
			const differ = otherOutcomes.flatMap((outcome) => {
				const prior = said.find((item) => item.key === outcome.key && item.value !== outcome.value)
				return prior === undefined
					? []
					: [{ key: outcome.key, left: prior.value, right: outcome.value }]
			})
			if (differ.length === 0) return []
			const witness = findMatrixWitness(left, right)
			if (witness === undefined) return []
			const detail = differ
				.map(({ key, left: prior, right: next }) => `${key} (${String(prior)} vs ${String(next)})`)
				.join(', ')
			return [
				buildMatrixFinding(
					left.id,
					'conflict',
					`${right.id} conflicts on ${detail} at ${JSON.stringify(witness)} (${time})`,
				),
			]
		})
	})
}

/**
 * Validates structural parse findings and static pairwise conflicts across `'ruled'` and `'today'`.
 *
 * @param matrix - The parsed matrix to audit.
 * @returns All structural and conflict findings, empty when the matrix is sound.
 */
export function scanMatrix(matrix: Matrix): readonly MatrixFinding[] {
	return [
		...matrix.findings,
		...scanMatrixConflicts(matrix.rows, 'ruled'),
		...scanMatrixConflicts(matrix.rows, 'today'),
	]
}

/**
 * Verifies a matrix against observed subject-outcome pairs from the system under test.
 *
 * @param matrix - The parsed matrix.
 * @param cases - Observed subject/outcome pairs.
 * @param time - Which matrix view to compare against. Default: `'today'`.
 * @returns Findings for uncovered subjects, conflicting matching rows, unread conditions, or
 * outcome disagreements.
 */
export function scanMatrixCases(
	matrix: Matrix,
	cases: readonly MatrixCase[],
	time: MatrixTime = 'today',
): readonly MatrixFinding[] {
	return cases.flatMap((entry) => {
		const name = entry.label ?? JSON.stringify(entry.subject)
		const matched = matrix.rows.filter((row) => readMatrixRow(row, entry.subject) === 'met')
		const unread = matrix.rows.filter((row) => readMatrixRow(row, entry.subject) === 'unread')
		const said = matched.flatMap((row) =>
			collectMatrixOutcomes(row, time).map(({ key, value }) => ({ id: row.id, key, value })),
		)
		const keys = [...new Set([...said.map(({ key }) => key), ...Object.keys(entry.observed)])]
		return [
			...(said.length === 0
				? [buildMatrixFinding(matrix.scope, 'outcome', `${name}: no row matches`)]
				: []),
			...unread.map((row) => {
				const fields = [
					...new Set(
						row.checks
							.filter((check) => readMatrixCheck(check, entry.subject) === 'unread')
							.map((check) => check.field),
					),
				]
				return buildMatrixFinding(
					row.id,
					'condition',
					`${name}: unread ${fields.length === 1 ? 'field' : 'fields'} ${fields.join(', ')}`,
				)
			}),
			...keys.flatMap((key) => {
				const values = said.filter((each) => each.key === key)
				const seen = Object.hasOwn(entry.observed, key) ? entry.observed[key] : undefined
				return [
					...(new Set(values.map(({ value }) => value)).size > 1
						? [
								buildMatrixFinding(
									values.map(({ id }) => id).join(' '),
									'conflict',
									`${name}: ${values.map(({ id, value }) => `${id} says ${key} ${String(value)}`).join(', ')}`,
								),
							]
						: []),
					...values
						.filter(({ value }) => value !== seen)
						.map(({ id, value }) =>
							buildMatrixFinding(
								id,
								'outcome',
								`${name}: table says ${key} ${String(value)}, observed ${String(seen)}`,
							),
						),
					...(values.length === 0 && seen !== undefined && said.length > 0
						? [
								buildMatrixFinding(
									matrix.scope,
									'outcome',
									`${name}: no row covers ${key} ${String(seen)}`,
								),
							]
						: []),
				]
			}),
		]
	})
}

/**
 * Reports subjects for which no active row concludes the requested outcome key.
 *
 * @param matrix - The parsed matrix.
 * @param subjects - Subjects that must each be answered.
 * @param key - The required outcome column name.
 * @param time - Which matrix view to check. Default: `'today'`.
 * @returns Findings for each unanswered subject.
 */
export function scanMatrixSilent(
	matrix: Matrix,
	subjects: readonly MatrixSubject[],
	key: string,
	time: MatrixTime = 'today',
): readonly MatrixFinding[] {
	return subjects
		.filter((subject) =>
			matrix.rows.every(
				(row) =>
					readMatrixRow(row, subject) !== 'met' ||
					!collectMatrixOutcomes(row, time).some((outcome) => outcome.key === key),
			),
		)
		.map((subject) =>
			buildMatrixFinding(
				matrix.scope,
				'outcome',
				`${JSON.stringify(subject)}: no row says its ${key}`,
			),
		)
}

/**
 * Reports active rows that match none of the supplied real subjects.
 *
 * @param matrix - The parsed matrix.
 * @param subjects - Representative subjects drawn from the real system.
 * @param time - Which matrix view defines active rows. Default: `'today'`.
 * @returns Condition findings for each unreached active row.
 */
export function scanMatrixIdle(
	matrix: Matrix,
	subjects: readonly MatrixSubject[],
	time: MatrixTime = 'today',
): readonly MatrixFinding[] {
	return matrix.rows
		.filter(
			(row) =>
				collectMatrixOutcomes(row, time).length > 0 &&
				!subjects.some((subject) => readMatrixRow(row, subject) === 'met'),
		)
		.map((row) =>
			buildMatrixFinding(row.id, 'condition', 'the row names nothing the system supplies'),
		)
}

/**
 * Reports declared values absent from every row checking the named column.
 *
 * @param matrix - The parsed matrix.
 * @param column - The condition column to inspect.
 * @param values - The complete catalog of values that must be covered.
 * @returns Column findings for each missing catalog value.
 */
export function scanMatrixUnlisted(
	matrix: Matrix,
	column: string,
	values: readonly MatrixValue[],
): readonly MatrixFinding[] {
	const named = collectMatrixValues(matrix, column)
	return values
		.filter((value) => !named.includes(value))
		.map((value) => buildMatrixFinding(String(value), 'column', `no row names it as a ${column}`))
}

/**
 * Reports rows whose `why` prose invokes a concept without checking any of its condition columns.
 *
 * @param matrix - The parsed matrix.
 * @param spoken - Pairs of prose word pattern and the condition field names that ground it.
 * @returns Condition findings for each ungrounded rationale.
 */
export function scanMatrixSpoken(
	matrix: Matrix,
	spoken: ReadonlyArray<readonly [pattern: RegExp, fields: readonly string[]]>,
): readonly MatrixFinding[] {
	return matrix.rows.flatMap((row) =>
		spoken.flatMap(([pattern, fields]) => {
			const match = pattern.exec(row.why)?.[0]
			return match === undefined || row.checks.some((check) => fields.includes(check.field))
				? []
				: [
						buildMatrixFinding(
							row.id,
							'condition',
							`speaks of ${match} with no ${fields.join(' or ')} check`,
						),
					]
		}),
	)
}

/**
 * Collects every distinct literal value referenced under one condition column of a matrix.
 *
 * @param matrix - The parsed matrix.
 * @param column - The condition field name.
 * @returns Unique values in first-seen order.
 */
export function collectMatrixValues(matrix: Matrix, column: string): readonly MatrixValue[] {
	return [
		...new Set(
			matrix.rows.flatMap((row) =>
				row.checks
					.filter((check) => check.field === column)
					.flatMap((check) => [check.value].flat()),
			),
		),
	]
}

/**
 * Groups all `owed` row identifiers across matrices sorted by owning unit name.
 *
 * @param matrices - The matrices to summarize.
 * @returns Grouped {@link MatrixOwed} backlog entries ordered by unit name.
 */
export function collectMatrixOwed(matrices: readonly Matrix[]): readonly MatrixOwed[] {
	const owed = matrices.flatMap((matrix) =>
		matrix.rows.flatMap(({ id, state, unit }) =>
			state === 'owed' && unit !== undefined ? [{ id, unit }] : [],
		),
	)
	return [...Map.groupBy(owed, ({ unit }) => unit)]
		.map(([unit, rows]) => ({ unit, ids: rows.map(({ id }) => id) }))
		.toSorted((left, right) => left.unit.localeCompare(right.unit, 'en'))
}

/**
 * Formats owed matrix rows as one compact summary line per unit.
 *
 * @param owed - The grouped backlog entries returned by {@link collectMatrixOwed}.
 * @returns Newline-separated lines reading `owed <unit>: <n> rows, <ids>`.
 */
export function renderMatrixOwed(owed: readonly MatrixOwed[]): string {
	return owed
		.map(({ unit, ids }) => `owed ${unit}: ${String(ids.length)} rows, ${ids.join(' ')}`)
		.join('\n')
}

/**
 * Deduplicates observed {@link MatrixCase} records by canonical subject and observed values, keeping
 * first occurrence order.
 *
 * @param cases - The raw recorded cases.
 * @returns The first case for each distinct `(subject, observed)` pair.
 */
export function filterMatrixDistinct(cases: readonly MatrixCase[]): readonly MatrixCase[] {
	const seen = new Set<string>()
	return cases.filter((entry) => {
		const key = canonicalStringify({ subject: entry.subject, observed: entry.observed })
		if (key === undefined) return true
		if (seen.has(key)) return false
		seen.add(key)
		return true
	})
}

/**
 * Evaluates a single {@link MatrixSubject} against a matrix and returns matched rules, unread
 * condition blockers, combined outcomes, and intra-subject conflicts.
 *
 * @param matrix - The parsed matrix.
 * @param subject - The flat subject record.
 * @param time - Which matrix view to inspect. Default: `'today'`.
 * @returns The detailed {@link MatrixTrace}.
 */
export function traceMatrix(
	matrix: Matrix,
	subject: MatrixSubject,
	time: MatrixTime = 'today',
): MatrixTrace {
	const matched: readonly MatrixTraceRow[] = matrix.rows.flatMap((row) => {
		if (readMatrixRow(row, subject) !== 'met') return []
		const outcomes = collectMatrixOutcomes(row, time)
		if (outcomes.length === 0) return []
		return [
			{
				id: row.id,
				...(row.section === undefined ? {} : { section: row.section }),
				why: row.why,
				outcomes,
			},
		]
	})
	const unread: readonly MatrixTraceUnread[] = matrix.rows.flatMap((row) => {
		if (readMatrixRow(row, subject) !== 'unread') return []
		const fields = [
			...new Set(
				row.checks
					.filter((check) => readMatrixCheck(check, subject) === 'unread')
					.map((check) => check.field),
			),
		]
		return [{ id: row.id, fields }]
	})
	const entries = matched.flatMap((row) =>
		row.outcomes.map(({ key, value }) => ({ id: row.id, key, value })),
	)
	const keys = [...new Set(entries.map(({ key }) => key))]
	const conflicts: readonly MatrixTraceConflict[] = keys.flatMap((key) => {
		const grouped = entries.filter((entry) => entry.key === key)
		return new Set(grouped.map(({ value }) => value)).size > 1
			? [{ key, entries: grouped.map(({ id, value }) => ({ id, value })) }]
			: []
	})
	return {
		subject,
		time,
		matched,
		unread,
		outcomes: Object.fromEntries(entries.map(({ key, value }) => [key, value] as const)),
		conflicts,
	}
}

/**
 * Checks a state-transition matrix for state-event completeness, nondeterminism, undeclared target
 * states, terminal-state exits, forward reachability from `initial`, and unintended sink states.
 *
 * @param matrix - The parsed decision matrix representing the transition table.
 * @param options - Catalog, initial/terminal states, column mapping, and guard combinations.
 * @returns Findings under rule `'transition'`, empty when the state machine passes every check.
 */
export function scanMatrixTransitions(
	matrix: Matrix,
	options: MatrixTransitionOptions,
): readonly MatrixFinding[] {
	const from = options.from ?? 'from'
	const eventField = options.event ?? 'event'
	const to = options.to ?? 'to'
	const terminal = options.terminal ?? []
	const guards = options.guards === undefined || options.guards.length === 0 ? [{}] : options.guards
	const time = options.time ?? 'ruled'
	const validInitial = options.initial.filter((state) => options.states.includes(state))
	const setupFindings: readonly MatrixFinding[] = [
		...(options.states.length === 0
			? [
					buildMatrixFinding(
						matrix.scope,
						'transition',
						'transition model declares at least one state',
					),
				]
			: []),
		...(options.events.length === 0
			? [
					buildMatrixFinding(
						matrix.scope,
						'transition',
						'transition model declares at least one event',
					),
				]
			: []),
		...(options.initial.length === 0
			? [
					buildMatrixFinding(
						matrix.scope,
						'transition',
						'transition model declares at least one initial state',
					),
				]
			: []),
		...options.initial
			.filter((state) => !options.states.includes(state))
			.map((state) =>
				buildMatrixFinding(String(state), 'transition', 'initial state is not declared'),
			),
		...terminal
			.filter((state) => !options.states.includes(state))
			.map((state) =>
				buildMatrixFinding(String(state), 'transition', 'terminal state is not declared'),
			),
	]
	const rowTargetFindings: readonly MatrixFinding[] = matrix.rows.flatMap((row) =>
		collectMatrixOutcomes(row, time)
			.filter((outcome) => outcome.key === to && !options.states.includes(outcome.value))
			.map((outcome) =>
				buildMatrixFinding(
					row.id,
					'transition',
					`undeclared target state ${String(outcome.value)}`,
				),
			),
	)
	const edges = new Map<MatrixValue, Set<MatrixValue>>()
	const cellFindings: readonly MatrixFinding[] = options.states.flatMap((state) =>
		options.events.flatMap((event) =>
			guards.flatMap((guard): readonly MatrixFinding[] => {
				const subject: MatrixSubject = { ...guard, [from]: state, [eventField]: event }
				const label = JSON.stringify(subject)
				const trace = traceMatrix(matrix, subject, time)
				const transitionConflict = trace.conflicts.find((conflict) => conflict.key === to)
				const target = Object.hasOwn(trace.outcomes, to) ? trace.outcomes[to] : undefined
				if (target !== undefined && options.states.includes(target)) {
					const outgoing = edges.get(state) ?? new Set<MatrixValue>()
					outgoing.add(target)
					edges.set(state, outgoing)
				}
				return [
					...(trace.matched.length === 0
						? [
								buildMatrixFinding(
									`${String(state)}/${String(event)}`,
									'transition',
									`${label}: missing transition cell`,
								),
							]
						: []),
					...trace.unread.map((entry) =>
						buildMatrixFinding(
							entry.id,
							'transition',
							`${label}: unread ${entry.fields.join(', ')}`,
						),
					),
					...(transitionConflict === undefined
						? []
						: [
								buildMatrixFinding(
									transitionConflict.entries.map((entry) => entry.id).join(' '),
									'transition',
									`${label}: conflicting transitions ${transitionConflict.entries.map((entry) => `${entry.id}=${String(entry.value)}`).join(', ')}`,
								),
							]),
					...(target !== undefined && !options.states.includes(target)
						? [
								buildMatrixFinding(
									`${String(state)}/${String(event)}`,
									'transition',
									`${label}: undeclared target state ${String(target)}`,
								),
							]
						: []),
					...(target !== undefined && terminal.includes(state) && target !== state
						? [
								buildMatrixFinding(
									`${String(state)}/${String(event)}`,
									'transition',
									`${label}: terminal state transitions to ${String(target)}`,
								),
							]
						: []),
				]
			}),
		),
	)
	const visited = new Set<MatrixValue>(validInitial)
	const queue: MatrixValue[] = [...validInitial]
	for (let index = 0; index < queue.length; index += 1) {
		const current = queue[index]
		if (current === undefined) continue
		for (const next of edges.get(current) ?? []) {
			if (visited.has(next)) continue
			visited.add(next)
			queue.push(next)
		}
	}
	const unreachableFindings: readonly MatrixFinding[] =
		validInitial.length === 0
			? []
			: options.states
					.filter((state) => !visited.has(state))
					.map((state) =>
						buildMatrixFinding(String(state), 'transition', 'state is unreachable from initial'),
					)
	const hasTargets =
		edges.size > 0 ||
		matrix.rows.some((row) =>
			collectMatrixOutcomes(row, time).some((outcome) => outcome.key === to),
		)
	const sinkFindings: readonly MatrixFinding[] = hasTargets
		? queue
				.filter(
					(state) =>
						!terminal.includes(state) &&
						![...(edges.get(state) ?? [])].some((next) => next !== state),
				)
				.map((state) =>
					buildMatrixFinding(
						String(state),
						'transition',
						'reachable non-terminal state has no outgoing exit',
					),
				)
		: []
	return [
		...setupFindings,
		...rowTargetFindings,
		...cellFindings,
		...unreachableFindings,
		...sinkFindings,
	]
}

/**
 * Formats matrix findings grouped by rule category for concise failure messages and audit output.
 *
 * @param findings - The findings returned by matrix scanners.
 * @returns Empty string when zero findings exist, otherwise rule-grouped sections.
 */
export function renderMatrixFindings(findings: readonly MatrixFinding[]): string {
	if (findings.length === 0) return ''
	const rules = [...new Set(findings.map((finding) => finding.rule))].toSorted((left, right) =>
		left.localeCompare(right, 'en'),
	)
	return rules
		.map((rule) => {
			const group = findings.filter((finding) => finding.rule === rule)
			return [
				`[${rule}] (${String(group.length)})`,
				...group.map((entry) => `- ${entry.id}: ${entry.detail}`),
			].join('\n')
		})
		.join('\n\n')
}

/**
 * Projects a {@link Matrix} into a pure structural {@link MatrixDefinition} assignable to logical
 * reasoning engines without importing a reasoning package.
 *
 * @param matrix - The parsed matrix.
 * @param time - Whether to compile `'ruled'` or `'today'` conclusions. Default: `'today'`.
 * @returns A structural logical definition excluding rows with no active conclusion.
 */
export function buildMatrixDefinition(
	matrix: Matrix,
	time: MatrixTime = 'today',
): MatrixDefinition {
	const rules: readonly MatrixDefinitionRule[] = matrix.rows.flatMap((row) => {
		const atoms: readonly MatrixAtom[] = collectMatrixOutcomes(row, time).map(({ key, value }) => ({
			form: 'atom',
			check: { field: key, operator: 'equals', value },
		}))
		const [first, ...rest] = atoms
		if (first === undefined) return []
		return [
			{
				id: row.id,
				name: row.id,
				description: row.why,
				premises: row.checks.map((check): MatrixAtom => ({
					form: 'atom',
					check: {
						field: check.field,
						operator: check.comparison,
						value: check.value,
					},
				})),
				conclusion:
					rest.length === 0 ? first : { form: 'compound', operator: 'and', operands: atoms },
			},
		]
	})
	return {
		reasoning: 'logical',
		id: `${matrix.scope}-${time}`,
		name: matrix.question === '' ? matrix.scope : matrix.question,
		strategy: 'forward',
		rules,
	}
}

/**
 * Verifies agreement between this module's evaluator and an external {@link MatrixReasonEngine}
 * across representative subjects.
 *
 * @param matrix - The parsed matrix.
 * @param subjects - Candidate subjects evaluated by both engines.
 * @param engine - The external reasoning engine to validate and evaluate against.
 * @param time - Which matrix view to compile and compare. Default: `'today'`.
 * @returns Findings for invalid definitions or rule-state disagreements; empty on parity.
 */
export function scanMatrixReason(
	matrix: Matrix,
	subjects: readonly MatrixSubject[],
	engine: MatrixReasonEngine,
	time: MatrixTime = 'today',
): readonly MatrixFinding[] {
	const definition = buildMatrixDefinition(matrix, time)
	if (definition.rules.length === 0) return []
	const checked = engine.validate(definition)
	if (!checked.valid) {
		return [buildMatrixFinding(matrix.scope, 'cell', checked.errors.map(String).join('; '))]
	}
	const seenSubjects = new Set<string>()
	const uniqueSubjects = subjects.filter((subject) => {
		const key = canonicalStringify(subject)
		if (key === undefined) return true
		if (seenSubjects.has(key)) return false
		seenSubjects.add(key)
		return true
	})
	const ruleIds = new Set(definition.rules.map((rule) => rule.id))
	return uniqueSubjects.flatMap((subject) => {
		const result = engine.reason(subject, definition)
		const evaluated = result.reasoning === 'logical' ? (result.rules ?? []) : []
		return [...ruleIds].flatMap((id) => {
			const row = matrix.rows.find((each) => each.id === id)
			const engineState = evaluated.find((entry) => entry.id === id)?.state
			const ownState = row === undefined ? undefined : readMatrixRow(row, subject)
			return engineState === ownState
				? []
				: [
						buildMatrixFinding(
							id,
							'condition',
							`${JSON.stringify(subject)}: engine reads ${String(engineState)}, matrix reads ${String(ownState)}`,
						),
					]
		})
	})
}

/**
 * Clones a matrix with the named row removed.
 *
 * @param matrix - The source matrix.
 * @param id - The row identifier to remove.
 * @returns A shallow clone of `matrix` omitting row `id`.
 * @throws An `Error` reading `Missing matrix row: <id>` when no row carries `id`.
 */
export function dropMatrixRow(matrix: Matrix, id: string): Matrix {
	const rows = matrix.rows.filter((row) => row.id !== id)
	if (rows.length === matrix.rows.length) {
		throw new Error(`Missing matrix row: ${id}`)
	}
	return { ...matrix, rows }
}

/**
 * Clones a matrix with the named row replaced by `transform`.
 *
 * @param matrix - The source matrix.
 * @param id - The row identifier to replace.
 * @param transform - The pure transform applied to the matching row.
 * @returns A shallow clone of `matrix` carrying the transformed row.
 * @throws An `Error` reading `Missing matrix row: <id>` when no row carries `id`.
 */
export function replaceMatrixRow(
	matrix: Matrix,
	id: string,
	transform: (row: MatrixRow) => MatrixRow,
): Matrix {
	if (!matrix.rows.some((row) => row.id === id)) {
		throw new Error(`Missing matrix row: ${id}`)
	}
	return {
		...matrix,
		rows: matrix.rows.map((row) => (row.id === id ? transform(row) : row)),
	}
}

/**
 * Clones a matrix with one row's concluded value for `key` set to `value`.
 *
 * @param matrix - The source matrix.
 * @param id - The row identifier to update.
 * @param key - The outcome column name to update or append.
 * @param value - The replacement scalar outcome value.
 * @returns A shallow clone of `matrix` with row `id` concluding `value` for `key`.
 * @throws An `Error` reading `Missing matrix row: <id>` when no row carries `id`.
 */
export function replaceMatrixOutcome(
	matrix: Matrix,
	id: string,
	key: string,
	value: MatrixValue,
): Matrix {
	return replaceMatrixRow(matrix, id, (row) => ({
		...row,
		outcomes: row.outcomes.some((outcome) => outcome.key === key)
			? row.outcomes.map((outcome) => (outcome.key === key ? { key, value } : outcome))
			: [...row.outcomes, { key, value }],
	}))
}

/**
 * Clones a matrix with one row's `why` rationale replaced.
 *
 * @param matrix - The source matrix.
 * @param id - The row identifier to update.
 * @param why - The replacement rationale text.
 * @returns A shallow clone of `matrix` carrying the updated rationale on row `id`.
 * @throws An `Error` reading `Missing matrix row: <id>` when no row carries `id`.
 */
export function replaceMatrixWhy(matrix: Matrix, id: string, why: string): Matrix {
	return replaceMatrixRow(matrix, id, (row) => ({ ...row, why }))
}

/**
 * Clones a matrix case with one observed outcome value replaced or added.
 *
 * @param entry - The source case.
 * @param key - The observed outcome name to overwrite or add.
 * @param value - The replacement scalar outcome value.
 * @returns A shallow clone of `entry` whose `observed` record carries `value` under `key`.
 * @remarks The clone is a negative control: a case whose observed outcome disagrees with its
 * matrix must fail the check that consumes it.
 *
 * @example
 * ```ts
 * import type { MatrixCase } from '@orkestrel/test'
 * import { replaceMatrixObserved } from '@orkestrel/test'
 *
 * const entry: MatrixCase = { label: 'idle --(start)--> busy', subject: {}, observed: { to: 'busy' } }
 * replaceMatrixObserved(entry, 'to', 'idle').observed // { to: 'idle' }
 * ```
 */
export function replaceMatrixObserved(
	entry: MatrixCase,
	key: string,
	value: MatrixValue,
): MatrixCase {
	return { ...entry, observed: { ...entry.observed, [key]: value } }
}

/**
 * Clones a matrix with an appended conflicting duplicate of row `id`.
 *
 * @param matrix - The source matrix.
 * @param id - The source row identifier to duplicate.
 * @param key - The outcome column name altered on the duplicate row.
 * @param value - The conflicting scalar outcome value.
 * @param duplicate - The duplicate row identifier. Default: `'<scope>-999'`.
 * @returns A shallow clone of `matrix` with the conflicting duplicate row appended.
 * @throws An `Error` reading `Missing matrix row: <id>` when no row carries `id`.
 */
export function appendMatrixConflict(
	matrix: Matrix,
	id: string,
	key: string,
	value: MatrixValue,
	duplicate = `${matrix.scope}-999`,
): Matrix {
	const source = matrix.rows.find((row) => row.id === id)
	if (source === undefined) {
		throw new Error(`Missing matrix row: ${id}`)
	}
	const updated = replaceMatrixOutcome(
		{ ...matrix, rows: [{ ...source, id: duplicate }] },
		duplicate,
		key,
		value,
	)
	return {
		...matrix,
		rows: [...matrix.rows, ...updated.rows],
	}
}

/**
 * Builds the Cartesian product of named matrix condition axes as flat subjects.
 *
 * @param axes - Ordered map from condition column name to candidate scalar values.
 * @returns Every combination of condition values in axis declaration order, `[{}]` for an empty
 * map, and `[]` when any axis list is empty.
 */
export function buildMatrixSubjects(
	axes: Readonly<Record<string, readonly MatrixValue[]>>,
): readonly MatrixSubject[] {
	return Object.entries(axes).reduce<readonly MatrixSubject[]>(
		(subjects, [field, values]) =>
			subjects.flatMap((subject) => values.map((value) => ({ ...subject, [field]: value }))),
		[{}],
	)
}

/**
 * Builds the state-transition table a lifecycle matrix concludes for every state and event pair.
 *
 * @typeParam TState - The states the entity moves between, as a string-literal union.
 * @typeParam TEvent - The events the entity accepts, as a string-literal union.
 * @param matrix - The parsed lifecycle matrix, whose condition columns are `from` and `event` and
 * whose outcome column is `to`.
 * @param states - Every state the entity can hold, in table order; each is both a `from` and a
 * permitted `to`.
 * @param events - Every event the entity accepts, in table order.
 * @param time - Whether to resolve `'ruled'` target rules or `'today'` active rules.
 * @returns One row per pair, states outer and events inner, named `<from> --(<event>)--> <to>`.
 * @throws Thrown when any pair concludes no `to` or a `to` outside `states`. One `Error` lists every
 * such pair and reads ``Matrix "<scope>" resolves outcome `to` outside the listed states in <bad>
 * of <total> cells: (from="<from>", event="<event>") -> <value or no value>; …. Expected one of
 * [<states>].``
 * @remarks The row's `from` and `event` come from the iteration and `to` from the matrix, so a
 * lifecycle table typed against the entity's own unions fails to typecheck when `states` or `events`
 * name a member the entity lacks.
 *
 * @example
 * ```ts
 * import { buildMatrixTransitions, parseMatrix } from '@orkestrel/test'
 *
 * const matrix = parseMatrix('lamp', LAMP_MATRIX_TEXT) // a lifecycle matrix over `off` and `on`
 * const rows = buildMatrixTransitions(matrix, ['off', 'on'], ['toggle'], 'today')
 * rows.map((row) => row.name) // ['off --(toggle)--> on', 'on --(toggle)--> off']
 * ```
 */
export function buildMatrixTransitions<TState extends string, TEvent extends string>(
	matrix: Matrix,
	states: readonly TState[],
	events: readonly TEvent[],
	time: MatrixTime,
): ReadonlyArray<StateTransition<TState, TEvent>> {
	const cells = states.flatMap((from) =>
		events.map((event) => {
			const value = resolveMatrix(matrix, { from, event }, time).to
			return { from, event, value, to: states.find((state) => state === value) }
		}),
	)
	const unlisted = cells.filter(({ to }) => to === undefined)
	if (unlisted.length > 0) {
		const listed = unlisted.map(
			({ from, event, value }) =>
				`(from=${JSON.stringify(from)}, event=${JSON.stringify(event)}) -> ${value === undefined ? 'no value' : JSON.stringify(value)}`,
		)
		throw new Error(
			`Matrix ${JSON.stringify(matrix.scope)} resolves outcome \`to\` outside the listed states in ${unlisted.length} of ${cells.length} cells: ${listed.join('; ')}. Expected one of ${JSON.stringify(states)}.`,
		)
	}
	return cells.flatMap(({ from, event, to }) =>
		to === undefined ? [] : [{ name: `${from} --(${event})--> ${to}`, from, event, to }],
	)
}

/**
 * Clones a matrix keeping only rows that satisfy `predicate`.
 *
 * @param matrix - The source matrix.
 * @param predicate - The predicate selecting kept rows.
 * @returns A shallow clone of `matrix` containing only matching rows in order.
 */
export function filterMatrixRows(matrix: Matrix, predicate: (row: MatrixRow) => boolean): Matrix {
	return {
		...matrix,
		rows: matrix.rows.filter(predicate),
	}
}
