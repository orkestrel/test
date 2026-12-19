/** Holds the last produced text and producer refusal across a retry history. */
export interface RetryObservation {
	/** Holds the last rendered value, when a producer has returned. */
	readonly last: string | undefined
	/** Holds the last refusal, preserved across successful producer calls. */
	readonly cause: unknown
}

/**
 * Records every call made to its handler.
 *
 * @typeParam TArgs - The argument tuple the recorded handler accepts.
 */
export interface RecorderInterface<TArgs extends readonly unknown[]> {
	/** Lists every recorded call, oldest first, each entry the arguments of one call. */
	readonly calls: readonly TArgs[]
	/** Reports how many calls have been recorded. */
	readonly count: number
	/** Holds the callback to hand to the code under test. */
	readonly handler: (...args: TArgs) => void
	/**
	 * Discards the recorded calls and keeps the recorder usable.
	 *
	 * @remarks The list is truncated in place, so a `calls` reference taken earlier empties too.
	 */
	clear(): void
}

/** Holds a fetch double that refuses every request, with the abort signal each request init carried. */
export interface RefusingFetchInterface {
	/**
	 * Lists the abort signal each request init carried, oldest first.
	 *
	 * @remarks Each read lists the requests refused so far, so read `signals` again after a later request.
	 */
	readonly signals: readonly AbortSignal[]
	/** Holds the fetch function to hand to the code under test; it reads no `this`, so it works detached. */
	readonly fetch: typeof globalThis.fetch
}

/**
 * Subscribes handlers to a typed event source.
 *
 * @typeParam TMap - The event names and argument tuples the source delivers.
 * @remarks The subscribe half is all this asks for, so a source that also removes handlers, emits,
 * or counts subscriptions satisfies it unchanged.
 */
export interface EventSourceInterface<TMap extends Record<string, readonly unknown[]>> {
	/**
	 * Subscribes a handler to an event.
	 *
	 * @param event - The event to subscribe to.
	 * @param handler - The handler that receives each delivery.
	 */
	on<K extends keyof TMap>(event: K, handler: (...args: TMap[K]) => void): void
}

/**
 * Maps event names to recorders for their delivered argument tuples.
 *
 * @typeParam TMap - The event names and argument tuples the source delivers.
 * @typeParam TName - The event names represented in the map.
 */
export type RecorderMap<
	TMap extends Record<string, readonly unknown[]>,
	TName extends keyof TMap,
> = { readonly [K in TName]: RecorderInterface<TMap[K]> }

/** Holds a real abort signal and controller instrumented with its live abort-listener tally. */
export interface SignalInterface {
	/** Holds the controller that owns the signal. */
	readonly controller: AbortController
	/** Holds the signal to hand to the code under test. */
	readonly signal: AbortSignal
	/** Reports the live abort-listener tally. */
	readonly count: number
}

/**
 * Represents one abort listener an instrumented signal installed, as its tally holds it.
 *
 * @remarks The members are the listener the caller supplied, the listener installed in its place,
 * the capture flag the pair was registered under, and the controller that removes the scope
 * subscription installed beside it, which is `undefined` where no other signal scopes the
 * registration.
 */
export type SignalRegistration = readonly [
	listener: EventListener | EventListenerObject,
	installed: EventListener | EventListenerObject,
	capture: boolean,
	cleanup: AbortController | undefined,
]

/** Represents a numbered resource factory with records of every creation and destruction. */
export interface ResourceFactoryInterface {
	/** Records the ids returned by `create`, in order. */
	readonly created: RecorderInterface<readonly [id: number]>
	/** Records the ids passed to `destroy`, in order. */
	readonly destroyed: RecorderInterface<readonly [id: number]>
	/**
	 * Creates a numbered resource.
	 *
	 * @returns The next monotonically increasing id.
	 * @remarks The id is the creation record's length plus one, so it counts allocations rather than
	 * live resources: a destroyed id is never reissued, and clearing `created` restarts the numbering
	 * at `1`.
	 */
	create(): number
	/**
	 * Destroys a numbered resource.
	 *
	 * @param id - The resource id to destroy.
	 * @remarks It records the id and nothing else: it frees nothing, refuses nothing, and accepts an
	 * id that was never created, so a suite asserts on the record rather than on a refusal.
	 */
	destroy(id: number): void
}

/** Represents the work one teardown entry performs when the list is destroyed. */
export type TeardownHandler = () => void | Promise<void>

/** Represents the cleanup a test adds as it goes and runs once, newest first, when it is done. */
export interface TeardownInterface {
	/** Reports how many handlers are registered. */
	readonly count: number
	/**
	 * Registers a handler to run when the list is destroyed.
	 *
	 * @param handler - The work to perform.
	 * @remarks Registration order is what `destroy` reverses, so the newest registration is undone
	 * first.
	 */
	add(handler: TeardownHandler): void
	/**
	 * Runs every registered handler in reverse registration order, awaiting each in turn, and empties
	 * the list.
	 *
	 * @throws The value the failed handler threw, by identity, when exactly one handler failed. An
	 * `AggregateError` carrying every thrown value in run order, when several did.
	 * @remarks Every handler runs, including after an earlier one throws or rejects. A handler
	 * registered while the run is in progress stays registered for the next call rather than joining
	 * this one. The snapshot it ran is discarded, so a repeated call runs nothing that already ran.
	 */
	destroy(): Promise<void>
}

/**
 * Configures a bounded asynchronous wait with an elapsed-time limit, a delay between readings, and
 * an abort signal.
 *
 * @remarks
 * A default belongs to the function that reads these bounds rather than to the shape, because the
 * consumers do not agree on one. Each states its own numbers in its `@remarks`.
 */
export interface WaitOptions {
	/** Holds the elapsed-time limit in milliseconds. */
	readonly budget?: number
	/** Holds the delay between readings in milliseconds. */
	readonly interval?: number
	/** Holds the signal that aborts the wait. */
	readonly signal?: AbortSignal
}

/** Configures a bounded retry, adding an optional producer-call limit to a bounded wait's bounds. */
export interface RetryOptions extends WaitOptions {
	/** Caps the number of producer calls. When omitted, only the time budget bounds the retry. */
	readonly attempts?: number
}

/**
 * Configures a bounded wait over a reading of text.
 *
 * @remarks
 * The two members are the arrival a wait is for and the departure it must see first. A screen that
 * replaces one sentence with another passes through a moment carrying both, so a wait that names
 * only the arrival can resolve on the frame the old sentence is still painted in. Name the
 * replaced sentence in `absent` and the wait resolves on the reading that carries one and not the
 * other.
 */
export interface TextWaitOptions extends WaitOptions {
	/** Determines whether the reading must equal the text rather than contain it. */
	readonly exact?: boolean
	/** Holds a sentence the reading must no longer carry when the wait resolves. */
	readonly absent?: string
}

/**
 * Configures which strings a collection over a value reads.
 *
 * @remarks
 * A result's texts and its record keys differ in who authored them: a key is the schema's, a value
 * is the run's. `keyed` names the choice, and `exclude` drops a subtree the reader owns another
 * proof for, such as a trace that narrates the run.
 */
export interface TextCollectionOptions {
	/** Determines whether record keys count as texts beside record values. Default: `false`. */
	readonly keyed?: boolean
	/** Names record keys whose entries and everything beneath them are left out. Default: none. */
	readonly exclude?: readonly string[]
}

/**
 * Subscribes a listener to one event source.
 *
 * @typeParam TArgs - The argument tuple the event delivers.
 * @param listener - The listener that receives each delivery.
 * @returns The cleanup that removes the listener, or `void` when the source needs none.
 */
export type EventSubscriber<TArgs extends readonly unknown[]> = (
	listener: (...args: TArgs) => void,
) => (() => void) | void

/**
 * Represents the JSON-safe projection of a type: every member JSON preserves, mapped to itself, and
 * every member it does not, mapped to `never`.
 *
 * @typeParam T - The type to project.
 * @remarks Intersect a parameter with this rather than constraining it to `JSONValue`. A `JSONValue`
 * constraint rejects every `interface`, because TypeScript grants an implicit index signature to a
 * type alias and never to an interface, and interfaces are what this project's public types are. A
 * value whose type survives the projection satisfies the intersection unchanged; one that carries a
 * method, a `Date`, a `Map`, the opaque `object` type, or a symbol-keyed member meets `never` at that
 * member and is rejected there. A member typed `undefined` is rejected the same way, because
 * serialization drops it from an object and rewrites it to `null` in an array, so the returned type
 * would claim a member the copy does not carry. An optional member survives, because its declared type
 * still narrows to what JSON keeps. A member declared `?: X | undefined` and passed an explicit
 * `undefined` is refused; declare it `?: X` and omit the member instead. `unknown` passes through
 * unvetted by the projection. For an `unknown` member, `roundTripJSON` refuses `undefined`,
 * functions, symbols, and non-finite numbers at runtime; JSON otherwise may silently reshape the
 * value, such as a `Date` to a string or a `Map` to `{}`.
 * @example
 * ```ts
 * interface Snapshot {
 * 	readonly id: string
 * 	readonly turns: number
 * }
 *
 * // { readonly id: string; readonly turns: number } — every member survives.
 * type Safe = JSONSafe<Snapshot>
 * ```
 */
export type JSONSafe<T> = unknown extends T
	? T
	: T extends string | number | boolean | null
		? T
		: T extends ReadonlyArray<infer E>
			? ReadonlyArray<JSONSafe<E>>
			: T extends (...args: never[]) => unknown
				? never
				: T extends object
					? object extends T
						? never
						: {
								readonly [K in keyof T]: K extends symbol ? never : JSONSafe<T[K]>
							}
					: never

/**
 * Covers any value the host `Headers` constructor accepts.
 *
 * @remarks Derived from the host constructor rather than named from a single library, so the type
 * resolves in every project against that project's own `Headers` declaration. The record,
 * entries-array, and `Headers` forms all satisfy it.
 */
export type HeadersSource = NonNullable<ConstructorParameters<typeof Headers>[0]>

/**
 * Represents one theme-and-viewport pair in the form a project configuration can serialize.
 *
 * @remarks
 * A capture matrix is declared twice — once in the configuration that registers one test project
 * per variant, and once in the suite that renders them — so this is the shape the two agree on.
 * Every member is data a JSON file can carry, which is what keeps it reachable from a
 * configuration; the browser environment's `CaptureVariant` extends it with the document change a
 * capture applies, which a configuration cannot carry.
 */
export interface JourneyVariant {
	/** Holds the variant's name, which is the second half of every filename a capture run writes. */
	readonly name: string
	/** Holds the viewport width in pixels. */
	readonly width: number
	/** Holds the viewport height in pixels. */
	readonly height: number
}

/**
 * Names the run state a statechart harness publishes through its status attribute.
 *
 * @remarks
 * Each arm is observable from the harness root alone, which is what lets a gate outside the page
 * decide from the markup rather than from anything the harness tells it. `pending` is a harness
 * whose inventory is incomplete: it is written at construction and replaced after every
 * declared row has rendered and the root carries the row count, so a gate that reads it has found a
 * harness whose rows never mounted. `idle` is a mounted harness standing ready with nothing
 * running. `running` is a run in flight. `passed` and `failed` are the two terminal readings, so a
 * gate waits for membership in that pair rather than for a fixed duration. An exceptional exit is
 * terminal too: a harness whose `state` reader throws writes `failed` and then rejects the run, so
 * the gate reads a terminal pair while the suite reads the throw.
 *
 * `STATECHART_STATUSES` lists the same arms in the order a run passes through them, so a gate that
 * needs the values at runtime reads them from there rather than respelling the union.
 */
export type StatechartStatus = 'pending' | 'idle' | 'running' | 'passed' | 'failed'

/**
 * Represents one row of a statechart table: the entity's state before an event, the event, and the
 * state that event must leave it in.
 *
 * @typeParam TState - The states the entity moves between, as a string-literal union.
 * @typeParam TEvent - The events the entity accepts, as a string-literal union.
 * @remarks The two unions are the entity's own vocabulary, so a table naming a state or an event the
 * entity does not have fails to typecheck rather than failing at runtime.
 */
export interface StateTransition<TState extends string, TEvent extends string> {
	/** Holds the row's name, which is prepended to the message of whatever the row throws. */
	readonly name: string
	/** Holds the state the row arranges before it acts. */
	readonly from: TState
	/** Holds the event the row applies to the arranged entity. */
	readonly event: TEvent
	/** Holds the state the row asserts the entity reached. */
	readonly to: TState
}

/**
 * Drives one {@link StateTransition} through the three phases that prove it.
 *
 * @typeParam TState - The states the entity moves between, as a string-literal union.
 * @typeParam TEvent - The events the entity accepts, as a string-literal union.
 * @typeParam TContext - The fixture the three phases drive.
 * @remarks Each phase receives the context and the part of the transition it is responsible for, so
 * a phase reads its subject from its own parameters rather than from the row it belongs to. A phase
 * may be synchronous or asynchronous, and `executeScenario` awaits each one before starting the
 * next.
 */
export interface StateScenario<TState extends string, TEvent extends string, TContext> {
	/** Holds the row this scenario drives. */
	readonly transition: StateTransition<TState, TEvent>
	/**
	 * Puts the entity into the transition's `from` state.
	 *
	 * @param context - The fixture this row drives.
	 * @param state - The transition's `from` state.
	 */
	arrange(context: TContext, state: TState): Promise<void> | void
	/**
	 * Applies the transition's event to the arranged entity.
	 *
	 * @param context - The fixture this row drives.
	 * @param event - The transition's event.
	 */
	act(context: TContext, event: TEvent): Promise<void> | void
	/**
	 * Checks that the entity reached the transition's `to` state.
	 *
	 * @param context - The fixture this row drives.
	 * @param state - The transition's `to` state.
	 * @remarks Whatever it throws is renamed with the row's name and rethrown.
	 */
	assert(context: TContext, state: TState): Promise<void> | void
}
/** Represents one fixture file as a name, media type, and immutable bytes. */
export interface FixtureFile {
	/** Holds the fixture filename presented to the input. */
	readonly name: string
	/** Holds the fixture media type. */
	readonly mime: string
	/** Holds bytes as integers from 0 through 255. */
	readonly bytes: readonly number[]
}

/** Configures native file-picker activation and its bounded provider wait. */
export interface ChoiceOptions {
	/** Selects real Tab traversal and Enter activation when true; pointer activation when false. Default: false. */
	readonly keyboard?: boolean
	/** Limits each provider wait in positive milliseconds. Default: 1000. */
	readonly budget?: number
}

/** Carries a resolved file-input selector and fixture selection to the browser provider. */
export interface ChooserRequest extends ChoiceOptions {
	/** Holds the provider selector for the input the browser journey resolved. */
	readonly selector: string
	/** Holds the fixture selection; an empty collection clears the input. */
	readonly files: readonly FixtureFile[]
}

/** Parses incremental text chunks into zero or more decoded records. */
export interface ChunkParserInterface<T> {
	/**
	 * Feeds one text chunk and returns the records decoded from it.
	 *
	 * @param chunk - The text chunk to parse.
	 * @returns The records decoded from this chunk, in order.
	 */
	parse(chunk: string): readonly T[]
}
