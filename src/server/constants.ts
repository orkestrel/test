import type {
	CacheOptions,
	ProgressDisplayMode,
	ProgressRelation,
	ProgressScope,
	ProgressSpanCategory,
	ProgressState,
} from './types.js'

/**
 * Caps the attempts `removeTree` makes before rethrowing a retryable removal error.
 */
export const REMOVE_TREE_MAX_ATTEMPTS = 10

/**
 * Names the synchronous delay, in milliseconds, `removeTree` waits between attempts.
 */
export const REMOVE_TREE_RETRY_DELAY_MS = 100

/**
 * Names the error codes `removeTree` retries; every other code rethrows immediately.
 */
export const REMOVE_TREE_RETRYABLE_CODES: readonly string[] = Object.freeze([
	'EBUSY',
	'ENOTEMPTY',
	'EPERM',
])

/**
 * Names the format version a progress file's `init` line carries; a reader refuses any other.
 */
export const PROGRESS_VERSION = 2

/**
 * Caps the characters a progress error message keeps.
 */
export const PROGRESS_MESSAGE_LIMIT = 300

/**
 * Caps the number of lines retained from a serialized error diff in progress diagnostics.
 */
export const PROGRESS_DIFF_LINES = 40

/**
 * Caps the characters retained from a serialized error diff in progress diagnostics.
 */
export const PROGRESS_DIFF_LIMIT = 2_400

/**
 * Caps the characters buffered per test case for ordinary console output in failure diagnostics.
 */
export const PROGRESS_CONSOLE_LIMIT = 4_096

/**
 * Caps the recent journey steps retained per test case for failure diagnostics.
 */
export const PROGRESS_STEP_LIMIT = 8

/**
 * Names the default interval in milliseconds between live progress heartbeat lines.
 */
export const PROGRESS_HEARTBEAT_INTERVAL_MS = 10_000

/**
 * Names the default duration threshold in milliseconds above which a case emits a slow warning.
 */
export const PROGRESS_SLOW_THRESHOLD_MS = 5_000

/**
 * Names the minimum interval in milliseconds between interactive terminal progress bar updates.
 */
export const PROGRESS_TTY_INTERVAL_MS = 100

/**
 * Names the null-prefixed console frame header used to carry browser trace payloads to reporters.
 */
export const PROGRESS_TRACE_PREFIX = '\u0000orkestrel:trace:'

/**
 * Keys the brand every `ProgressReporter` carries, registered so that each copy of this package
 * reads the same key.
 */
export const PROGRESS_BRAND: unique symbol = Symbol.for('@orkestrel/test.ProgressReporter')

/**
 * Keys the wrapper marker attached to `onConsoleLog` so trace suppression wraps at most once.
 */
export const PROGRESS_CONSOLE_BRAND: unique symbol = Symbol.for(
	'@orkestrel/test.ProgressConsoleFilter',
)

/**
 * Names the label a rendered progress reading prints for each failure relation.
 */
export const PROGRESS_LABELS: Readonly<Record<ProgressRelation, string>> = Object.freeze({
	first: 'FIRST',
	bail: 'AFTER-BAIL',
	later: 'FAILED',
})

/** Lists every run state a progress reading can report. */
export const PROGRESS_STATES: readonly ProgressState[] = Object.freeze([
	'live',
	'passed',
	'interrupted',
	'failed',
])

/** Lists every failure bail relation a progress reading assigns. */
export const PROGRESS_RELATIONS: readonly ProgressRelation[] = Object.freeze([
	'first',
	'later',
	'bail',
])

/** Lists every display mode a progress narrator accepts. */
export const PROGRESS_DISPLAY_MODES: readonly ProgressDisplayMode[] = Object.freeze([
	'auto',
	'tty',
	'line',
	'silent',
])

/** Lists every span category a progress span event carries. */
export const PROGRESS_SPAN_CATEGORIES: readonly ProgressSpanCategory[] = Object.freeze([
	'journey',
	'harness',
	'annotation',
	'stage',
])

/** Lists every finished span scope in coarse-to-fine tie-breaking order. */
export const PROGRESS_SCOPES: readonly ProgressScope[] = Object.freeze([
	'stage',
	'project',
	'module',
	'hook',
	'case',
	'step',
])

/** Caps the span or drift entries rendered when no explicit limit is given. */
export const PROGRESS_SPAN_LIMIT = 20

/** Names the environment variable that turns the result cache on when it equals `1`. */
export const CACHE_ENVIRONMENT = 'ORKESTREL_TEST_CACHE'

/**
 * Caps the entries kept per cache scope when no explicit limit is given; it must exceed the entries
 * one run writes, so a run never removes its own entries.
 */
export const CACHE_LIMIT = 1_000

/**
 * Lists the `npm_lifecycle_event` values of a release, under which the result cache never reads or
 * writes.
 */
export const CACHE_LIFECYCLES: readonly string[] = Object.freeze([
	'prepublishOnly',
	'prepack',
	'prepare',
	'publish',
])

/**
 * Caps the files and directories a tool package can hold outside `node_modules`; a larger package
 * turns the result cache off for the call.
 */
export const CACHE_FILE_LIMIT = 16_384

/**
 * Caps the installed packages one dependency walk can reach; a larger graph turns the result cache
 * off for the call.
 */
export const CACHE_PACKAGE_LIMIT = 512

/** Caps the bytes of one stored cache entry `readCache` reads; a larger entry is a miss. */
export const CACHE_ENTRY_LIMIT = 1_048_576

/** Names the age in milliseconds past which a cache writer's temporary file counts as abandoned. */
export const CACHE_STALE_MS = 3_600_000

/**
 * Configures the result cache `scanTLA` uses, keyed by the installed `tla` engine and the
 * `TLA_TS_RUNTIME_DIFFERENTIAL` switch it reads.
 */
export const TLA_CACHE_OPTIONS: CacheOptions = Object.freeze({
	scope: 'tla',
	tools: Object.freeze(['tla']),
	variables: Object.freeze(['TLA_TS_RUNTIME_DIFFERENTIAL']),
})
