/** Names the structural, soundness, or checking rule flagged by a {@link TLAFinding}. */
export type TLARule =
	| 'compile'
	| 'note'
	| 'skipped'
	| 'unbounded'
	| 'unused'
	| 'import'
	| 'exit'
	| 'header'
	| 'invariants'
	| 'violation'
	| 'deadlock'
	| 'failure'
	| 'warning'
	| 'incomplete'
	| 'budget'
	| 'control'
	| 'uncontrolled'

/** Reports the execution tier selected by the TLA-ts compiler for a model. */
export type TLATier = 'native' | 'canonical'

/** Describes one source fault, silent-skip risk, or model-check violation for a TLA-ts spec. */
export interface TLAFinding {
	/** Holds the spec name or invariant identifier that failed. */
	readonly name: string
	/** Holds the rule category violated. */
	readonly rule: TLARule
	/** Holds the human-readable diagnosis of the fault or violation. */
	readonly detail: string
	/** Holds formatted state-trace lines when a counterexample trace was produced. */
	readonly trace?: readonly string[]
}

/** Describes one in-memory planted mutant proving an invariant or deadlock check can fail. */
export interface TLAControl {
	/** Holds the invariant name or `'deadlock'` that the mutant must trip. */
	readonly target: string
	/** Holds the exact source substring replaced; must occur exactly once in the spec. */
	readonly from: string
	/** Holds the replacement text applied for the mutant run. */
	readonly to: string
}

/** Declares the checked contract and budgets for one tracked `*.tla.ts` specification. */
export interface TLACase {
	/** Holds the camelCase spec stem without `.tla.ts`. */
	readonly name: string
	/** Holds repository-relative source paths covered by the specification. */
	readonly subjects: readonly string[]
	/** Controls whether deadlock checking is enabled; required with no default. */
	readonly deadlock: boolean
	/** Holds the exact set of invariant names expected in the compiled config. */
	readonly invariants: readonly string[]
	/** Holds the maximum distinct states permitted before reporting a `budget` finding. */
	readonly states: number
	/** Holds planted mutants covering every declared invariant and `deadlock` when enabled. */
	readonly controls: readonly TLAControl[]
	/** Holds optional `file:line` citation for a documented contract boundary. */
	readonly contract?: string
	/** Holds optional `maxStoredValues` ceiling forwarded to the engine. */
	readonly stored?: number
	/** Holds optional `maxHeapObjects` ceiling forwarded to the engine. */
	readonly heap?: number
}

/**
 * Supplies a virtual POSIX single-file input to {@link TLAEngineInterface.compile}.
 *
 * @remarks
 * Mirrors `tla@0.0.22`'s `CompileOptions` shape verbatim (including `fileName`) so the real
 * `tla` namespace satisfies {@link TLAEngineInterface} structurally with zero wrappers.
 */
export interface TLASource {
	/** Holds the full TypeScript specification source text. */
	readonly source: string
	/** Holds the virtual POSIX path (mirrors `tla` `CompileOptions.fileName`, for example `'/batchSchedulerFence.tla.ts'`). */
	readonly fileName: string
	/** Holds the virtual filesystem map (empty for single-file hermetic compiles). */
	readonly files: ReadonlyMap<string, string>
}

/** Describes the minimum compiled specification shape returned by {@link TLAEngineInterface.compile}. */
export interface TLASpec {
	/** Holds the lowered TLA+ module source text. */
	readonly source: string
	/** Holds the raw TLA+ `.cfg` configuration text. */
	readonly config: string
}

/** Describes the parsed model configuration shape returned by {@link TLAEngineInterface.parseConfig}. */
export interface TLAConfig {
	/** Controls whether TLC checks for deadlock states (mirrors `tla@0.0.22` `ModelConfig.checkDeadlock`). */
	readonly checkDeadlock: boolean
	/** Lists the invariant operator names configured for checking (mirrors `tla@0.0.22` `ModelConfig.invariants`). */
	readonly invariants: string[]
}

/**
 * Describes the minimal structural engine surface required to compile and check TLA-ts specs.
 *
 * @remarks
 * Matches `tla@0.0.22` exports (`compile`, `check`, `parseConfig`, `formatValue`) verbatim so
 * consumers inject `import * as tla from 'tla'` directly without wrapping or type assertions.
 */
export interface TLAEngineInterface<
	TSpec extends TLASpec = TLASpec,
	TConfig extends TLAConfig = TLAConfig,
> {
	/** Compiles one virtual POSIX TLA-ts specification into a raw spec object. */
	compile(input: TLASource): Promise<TSpec>
	/** Executes one bounded TLC model check over a compiled spec and config object. */
	check(
		input: Omit<NoInfer<TSpec>, 'config'> & {
			readonly config: NoInfer<TConfig>
			readonly workers?: number
			readonly isContinued?: boolean
			readonly isFingerprintDistanceSkipped?: boolean
			readonly maxStoredValues?: number
			readonly maxHeapObjects?: number
			readonly onProgress?: (event: unknown) => void
			readonly onPrint?: (text: string) => void
		},
	): Promise<unknown>
	/** Parses a raw TLA+ `.cfg` string into a structured config object (mirrors `tla`'s `parseConfig`). */
	parseConfig(text: string): TConfig
	/** Formats one TLC trace value into a readable string (mirrors `tla`'s `formatValue`). */
	formatValue(value: unknown): string
}

/** Holds parsed `// Traces:` and `// Contract boundary:` citations extracted from a spec header. */
export interface TLACitationSet {
	/** Holds source citations parsed from `// Traces:` comment lines. */
	readonly traces: readonly string[]
	/** Holds contract citations parsed from `// Contract boundary:` comment lines. */
	readonly contracts: readonly string[]
}

/** Summarizes one completed TLA-ts scan including search statistics and all findings. */
export interface TLAResult {
	/** Holds the scanned spec stem name. */
	readonly name: string
	/** Holds the lowered execution tier when reported by the compiler. */
	readonly tier?: TLATier
	/** Holds total generated states across the base check. */
	readonly generated: number
	/** Holds distinct reached states across the base check. */
	readonly distinct: number
	/** Holds maximum BFS search depth reached during the base check. */
	readonly depth: number
	/** Holds every finding reported for the spec, empty when clean. */
	readonly findings: readonly TLAFinding[]
}
