import type { TLARule } from './types.js'

/** Lists every rule category a {@link TLAFinding} can report. */
export const TLA_RULES: readonly TLARule[] = Object.freeze([
	'compile',
	'note',
	'skipped',
	'unbounded',
	'unused',
	'import',
	'exit',
	'header',
	'invariants',
	'violation',
	'deadlock',
	'failure',
	'warning',
	'incomplete',
	'budget',
	'control',
	'uncontrolled',
])

/** Sets the default `maxStoredValues` ceiling forwarded to `tla` checks. */
export const TLA_DEFAULT_STORED = 500_000

/** Sets the default `maxHeapObjects` ceiling forwarded to `tla` checks. */
export const TLA_DEFAULT_HEAP = 500_000

/** Lists primitive and open TypeScript types that `tla` silently samples without emitting notes. */
export const TLA_UNBOUNDED_TYPES: readonly string[] = Object.freeze([
	'string',
	'number',
	'bigint',
	'unknown',
	'any',
	'symbol',
	'object',
])

/** Lists array, set, and map mutating method names treated as state writes in static checks. */
export const TLA_MUTATOR_METHODS: readonly string[] = Object.freeze([
	'add',
	'clear',
	'delete',
	'fill',
	'pop',
	'push',
	'reverse',
	'set',
	'shift',
	'sort',
	'splice',
	'unshift',
])
