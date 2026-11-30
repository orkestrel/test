import type { MatrixComparison, MatrixPart, MatrixState } from './types.js'

/** Names the required Markdown section heading explaining how matrix cells are read. */
export const MATRIX_READING = 'Reading'

/** Lists the exact header cells identifying a matrix's axis declaration table. */
export const MATRIX_AXES: readonly string[] = Object.freeze(['column', 'part', 'from'])

/** Lists the admitted `part` values for declared matrix axes. */
export const MATRIX_PARTS: readonly MatrixPart[] = Object.freeze(['condition', 'outcome'])

/** Lists the admitted `state` values for matrix rule rows. */
export const MATRIX_STATES: readonly MatrixState[] = Object.freeze(['holds', 'owed', 'out'])

/** Lists fixed metadata column headers permitted on every rule table alongside declared axes. */
export const MATRIX_FIXED: readonly string[] = Object.freeze([
	'id',
	'effect',
	'scope',
	'message',
	'why',
	'state',
	'today',
])

/** Lists admitted qualification effects when a matrix row sets `effect`. */
export const MATRIX_EFFECTS: readonly string[] = Object.freeze([
	'restriction',
	'referral',
	'condition',
])

/** Lists leading operator keywords forbidden as unquoted scalar cell values. */
export const MATRIX_WORDS: readonly string[] = Object.freeze(['not', 'none', 'outside'])

/** Lists syntax delimiters forbidden inside unquoted scalar cell values. */
export const MATRIX_SIGNS: readonly string[] = Object.freeze(['|', '..', '<', '>', '=', '"'])

/** Maps numeric boundary prefix operators in cells to {@link MatrixComparison} operators. */
export const MATRIX_BOUNDS: Readonly<Record<string, MatrixComparison>> = Object.freeze({
	'>=': 'from',
	'<=': 'to',
	'>': 'above',
	'<': 'below',
})
