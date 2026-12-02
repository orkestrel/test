/** Represents one scalar value a matrix cell or subject field holds. */
export type MatrixValue = string | number | boolean

/**
 * Names the comparison a {@link MatrixCheck} applies between a subject field and its expected
 * value.
 */
export type MatrixComparison =
	| 'equals'
	| 'not'
	| 'any'
	| 'none'
	| 'above'
	| 'below'
	| 'from'
	| 'to'
	| 'between'
	| 'outside'

/** Configures one condition check read from a matrix cell. */
export interface MatrixCheck {
	/** Holds the subject key read by this check. */
	readonly field: string
	/** Holds the comparison applied to the resolved value. */
	readonly comparison: MatrixComparison
	/** Holds the expected value, list, or inclusive numeric bounds. */
	readonly value: MatrixValue | readonly MatrixValue[]
}

/** Represents one concluded outcome key-value pair on a matrix row. */
export interface MatrixOutcome {
	/** Holds the outcome column name. */
	readonly key: string
	/** Holds the concluded value. */
	readonly value: MatrixValue
}

/** Names whether a declared matrix column is read as a condition or concluded as an outcome. */
export type MatrixPart = 'condition' | 'outcome'

/** Describes one column declared under a matrix's axes table. */
export interface MatrixAxis {
	/** Holds the column header name. */
	readonly column: string
	/** Holds whether the column is checked or concluded. */
	readonly part: MatrixPart
	/** Holds where the column's values originate in the system under test. */
	readonly source: string
}

/** Names the implementation state of a matrix row. */
export type MatrixState = 'holds' | 'owed' | 'out'

/** Selects whether matrix evaluation reads ruled target outcomes or current behavior. */
export type MatrixTime = 'ruled' | 'today'

/** Describes one parsed rule row of a Markdown decision matrix. */
export interface MatrixRow {
	/** Holds the stable rule identifier `<scope>-<n>`. */
	readonly id: string
	/** Holds the condition checks required for the row to match. */
	readonly checks: readonly MatrixCheck[]
	/** Holds the target outcomes asserted when the row holds. */
	readonly outcomes: readonly MatrixOutcome[]
	/** Holds the human rationale explaining the rule. */
	readonly why: string
	/** Holds whether the row is active, owed to a future unit, or out of use. */
	readonly state: MatrixState
	/** Holds the owning work unit when `state` is `'owed'`. */
	readonly unit?: string
	/** Holds the current outcome value while the row is owed. */
	readonly today?: MatrixValue
	/** Holds the optional qualification effect (`restriction`, `referral`, `condition`). */
	readonly effect?: string
	/** Holds the optional affected scope named beside `effect`. */
	readonly scope?: string
	/** Holds the optional user-facing message template named beside `effect`. */
	readonly message?: string
	/** Holds the nearest Markdown heading grouping the table that defines this row. */
	readonly section?: string
}

/** Names the structural or behavioral rule flagged by a {@link MatrixFinding}. */
export type MatrixRule =
	| 'axis'
	| 'cell'
	| 'column'
	| 'condition'
	| 'conflict'
	| 'id'
	| 'outcome'
	| 'question'
	| 'reading'
	| 'state'
	| 'today'
	| 'transition'

/** Describes one structural fault or behavioral mismatch reported for a matrix. */
export interface MatrixFinding {
	/** Holds the row id, column name, or matrix scope that failed. */
	readonly id: string
	/** Holds the rule category violated. */
	readonly rule: MatrixRule
	/** Holds the human-readable diagnosis of the fault or mismatch. */
	readonly detail: string
}

/** Represents a read Markdown matrix file alongside its structural parse findings. */
export interface Matrix {
	/** Holds the file scope name. */
	readonly scope: string
	/** Holds the opening question paragraph. */
	readonly question: string
	/** Holds the reading contract section text. */
	readonly reading: string
	/** Holds the valid condition and outcome axes declared in the file. */
	readonly axes: readonly MatrixAxis[]
	/** Holds every parsed rule row. */
	readonly rows: readonly MatrixRow[]
	/** Holds structural parse findings, empty for a well-formed matrix. */
	readonly findings: readonly MatrixFinding[]
}

/** Represents the flat subject evaluated against a matrix. */
export type MatrixSubject = Readonly<Record<string, MatrixValue>>

/** Names the three-valued evaluation result of checking one condition or row against a subject. */
export type MatrixVerdict = 'met' | 'unmet' | 'unread'

/** Pairs a subject with what the real implementation was observed to produce for it. */
export interface MatrixCase {
	/** Holds an optional case identifier for failure reports. */
	readonly label?: string
	/** Holds the subject fields evaluated against the matrix. */
	readonly subject: MatrixSubject
	/** Holds the actual outcome values observed from the system under test. */
	readonly observed: MatrixSubject
}

/** Groups matrix row identifiers still owed under one unit name. */
export interface MatrixOwed {
	/** Holds the unit name responsible for closing the listed rows. */
	readonly unit: string
	/** Holds the row identifiers owed to that unit. */
	readonly ids: readonly string[]
}

/** Represents an atomic predicate expression in the structural reasoner definition bridge. */
export interface MatrixAtom {
	/** Identifies an atomic predicate node. */
	readonly form: 'atom'
	/** Holds the predicate check in structural reasoner form. */
	readonly check: {
		/** Holds the subject key read by the check. */
		readonly field: string
		/** Holds the comparison operator. */
		readonly operator: MatrixComparison
		/** Holds the expected value, list, or inclusive numeric bounds. */
		readonly value: MatrixValue | readonly MatrixValue[]
	}
}

/** Represents a conjunction of conclusion atoms in the structural reasoner definition bridge. */
export interface MatrixCompound {
	/** Identifies a compound logical connective node. */
	readonly form: 'compound'
	/** Identifies logical conjunction. */
	readonly operator: 'and'
	/** Holds the conjoined conclusion atoms. */
	readonly operands: readonly MatrixAtom[]
}

/** Represents a rule expression node in the structural reasoner definition bridge. */
export type MatrixExpression = MatrixAtom | MatrixCompound

/** Represents one compiled rule in a {@link MatrixDefinition}. */
export interface MatrixDefinitionRule {
	/** Holds the stable rule identifier. */
	readonly id: string
	/** Holds the rule name. */
	readonly name: string
	/** Holds the rationale carried from `why`. */
	readonly description: string
	/** Holds the condition atoms that must all hold. */
	readonly premises: readonly MatrixAtom[]
	/** Holds the asserted outcome atom or conjunction. */
	readonly conclusion: MatrixExpression
}

/**
 * Represents a pure structural logical definition derived from a {@link Matrix}, compatible with
 * logical reasoning engines without taking a runtime package dependency.
 */
export interface MatrixDefinition {
	/** Selects the logical reasoning strategy. */
	readonly reasoning: 'logical'
	/** Holds the definition identifier `<scope>-<time>`. */
	readonly id: string
	/** Holds the question answered by the matrix. */
	readonly name: string
	/** Selects forward fixpoint evaluation. */
	readonly strategy: 'forward'
	/** Holds the compiled rule list. */
	readonly rules: readonly MatrixDefinitionRule[]
}

/** Summarizes structural validation returned by a {@link MatrixReasonEngine}. */
export interface MatrixReasonValidation {
	/** Indicates whether the definition passed engine validation. */
	readonly valid: boolean
	/** Lists validation diagnostics when invalid. */
	readonly errors: readonly unknown[]
}

/** Summarizes one rule's evaluated state returned by a {@link MatrixReasonEngine}. */
export interface MatrixReasonRuleResult {
	/** Holds the evaluated rule identifier. */
	readonly id: string
	/** Holds whether the rule was met, unmet, or unread. */
	readonly state: MatrixVerdict
}

/** Summarizes one subject evaluation returned by a {@link MatrixReasonEngine}. */
export interface MatrixReasonResult {
	/** Holds the reasoning discriminant returned by the engine. */
	readonly reasoning: string
	/** Holds evaluated rule states when `reasoning` is `'logical'`. */
	readonly rules?: readonly MatrixReasonRuleResult[]
}

/**
 * Abstracts the minimal structural logical-reasoning interface verified against external engines in
 * matrix parity proofs.
 */
export interface MatrixReasonEngine {
	/** Validates a compiled {@link MatrixDefinition}. */
	validate(definition: MatrixDefinition): MatrixReasonValidation
	/** Evaluates one {@link MatrixSubject} against a compiled {@link MatrixDefinition}. */
	reason(subject: MatrixSubject, definition: MatrixDefinition): MatrixReasonResult
}

/** Summarizes one matched rule row captured by {@link traceMatrix}. */
export interface MatrixTraceRow {
	/** Holds the matched row identifier. */
	readonly id: string
	/** Holds the nearest section heading grouping the rule, when present. */
	readonly section?: string
	/** Holds the row rationale. */
	readonly why: string
	/** Holds the active outcomes asserted by the row. */
	readonly outcomes: readonly MatrixOutcome[]
}

/** Records a row whose evaluation was blocked by missing or incompatible subject fields. */
export interface MatrixTraceUnread {
	/** Holds the unread row identifier. */
	readonly id: string
	/** Holds the distinct condition field names that evaluated as `'unread'`. */
	readonly fields: readonly string[]
}

/** Records multiple distinct active outcome values concluded for one outcome key. */
export interface MatrixTraceConflict {
	/** Holds the conflicting outcome key. */
	readonly key: string
	/** Holds the disagreeing row identifiers and concluded values. */
	readonly entries: ReadonlyArray<{ readonly id: string; readonly value: MatrixValue }>
}

/** Captures the full rule trace, unread blockers, outcomes, and conflicts for one subject. */
export interface MatrixTrace {
	/** Holds the evaluated subject. */
	readonly subject: MatrixSubject
	/** Holds the time view used during evaluation. */
	readonly time: MatrixTime
	/** Holds active rows that matched the subject. */
	readonly matched: readonly MatrixTraceRow[]
	/** Holds rows whose checks evaluated as `'unread'` for the subject. */
	readonly unread: readonly MatrixTraceUnread[]
	/** Holds combined resolved outcomes across matched rows. */
	readonly outcomes: Readonly<Record<string, MatrixValue>>
	/** Holds any intra-subject outcome disagreements across matched rows. */
	readonly conflicts: readonly MatrixTraceConflict[]
}

/** Configures formal state-transition model checks performed by {@link scanMatrixTransitions}. */
export interface MatrixTransitionOptions {
	/** Lists the complete declared state catalog. */
	readonly states: readonly MatrixValue[]
	/** Lists the complete declared event or door catalog. */
	readonly events: readonly MatrixValue[]
	/** Lists states from which reachability begins. */
	readonly initial: readonly MatrixValue[]
	/** Lists absorbing terminal states that must not transition to another state. */
	readonly terminal?: readonly MatrixValue[]
	/** Holds the source-state condition column name. Default: `'from'`. */
	readonly from?: string
	/** Holds the event condition column name. Default: `'event'`. */
	readonly event?: string
	/** Holds the target-state outcome column name. Default: `'to'`. */
	readonly to?: string
	/** Lists guard assignments checked across every state-event pair. Default: `[{}]`. */
	readonly guards?: readonly MatrixSubject[]
	/** Selects `'ruled'` or `'today'` outcomes. Default: `'ruled'`. */
	readonly time?: MatrixTime
}
