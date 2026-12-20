import type { WaitOptions } from '@src/core'
import type { FrameLocator, Page } from 'playwright'
import type { TestCase, TestModule, TestSuite, VitestPluginContext } from 'vitest/node'

/** Supplies the real Playwright page and tester frame to a native chooser command. */
export interface ChooserContext {
	/** Holds the Playwright page that emits the native chooser event. */
	readonly page: Page
	/** Holds the tester frame that contains the resolved input. */
	readonly iframe: FrameLocator
}

/** Holds a temporary directory a test owns, writes into, reads back, and removes when it is done. */
export interface ScratchInterface {
	/** Holds the absolute path of the allocated directory. */
	readonly path: string
	/**
	 * Writes a file, creating each parent directory that does not exist.
	 *
	 * @param target - A relative or absolute file path contained by the scratch directory.
	 * @param text - The file contents.
	 * @returns The absolute path of the written file.
	 * @throws When the target resolves outside the scratch directory, the scratch root is missing, a symbolic
	 * link, or a file, or the host refuses to write the file.
	 */
	write(target: string, text: string): string
	/**
	 * Reads a file.
	 *
	 * @param target - A relative or absolute file path contained by the scratch directory.
	 * @returns The file contents, or `undefined` when no file can be read, including through a
	 * symbolic link whose target is missing.
	 * @throws When the path is a directory, resolves outside the scratch directory, or its root is a symbolic
	 * link or file. Reading follows links, so a link the host cannot resolve — a cycle, for one —
	 * surfaces the host's own error rather than `undefined`.
	 */
	read(target: string): string | undefined
	/**
	 * Reports whether a path exists without following its final symbolic link.
	 *
	 * @param target - A relative or absolute path contained by the scratch directory.
	 * @returns True if the entry exists, including a symbolic link whose target is
	 * missing; false otherwise.
	 * @throws When the path resolves outside the scratch directory or its root is a symbolic link or file.
	 */
	has(target: string): boolean
	/**
	 * Lists the names directly inside a directory in sorted order.
	 *
	 * @param target - A relative or absolute directory path contained by the scratch directory.
	 * Default: the scratch root.
	 * @returns The sorted entry names, without their parent paths.
	 * @throws When the path resolves outside the scratch directory, the target is missing or is not a
	 * directory, or the scratch root is a symbolic link or file.
	 */
	names(target?: string): readonly string[]
	/**
	 * Creates a directory and every missing parent.
	 *
	 * @param target - A relative or absolute directory path contained by the scratch directory.
	 * @returns The absolute path of the directory.
	 * @throws When the path resolves outside the scratch directory, the target exists and is not a directory,
	 * or the scratch root is missing, a symbolic link, or a file.
	 */
	ensure(target: string): string
	/**
	 * Creates a symbolic link at a contained path, creating its missing parent directories.
	 *
	 * @param target - The relative or absolute contained path where the link is created. Unlike
	 * `node:fs`'s `symlinkSync(target, path)` vocabulary, this interface consistently calls the
	 * contained path the target.
	 * @param source - The destination path the link points at. The stored value is a path naming that
	 * destination, but its exact text is not promised. The path may name a destination outside the
	 * scratch directory and is not containment-checked.
	 * @returns The absolute path of the created link, whatever host mechanism created it.
	 * @throws When the target resolves outside the scratch directory, the scratch root is missing, a symbolic
	 * link, or a file, or the host refuses to create the link, including a host that creates no
	 * symbolic link when the source names an existing non-directory.
	 * @remarks {@link createLink} owns the host-specific link mechanism.
	 */
	link(target: string, source: string): string
	/**
	 * Removes a file, an empty directory, or a directory and its descendants.
	 *
	 * @param target - A relative or absolute path contained by the scratch directory. A missing target
	 * is a no-op. A final symbolic link is removed without following it, so its destination survives.
	 * @throws When the target resolves outside the scratch directory, when it names the allocation itself
	 * lexically or through an intermediate symbolic link, when the scratch root is missing, a symbolic
	 * link, or a file, or when the host refuses to remove the target.
	 */
	remove(target: string): void
	/**
	 * Removes the allocated directory and everything in it when its identity still matches.
	 *
	 * @throws When the host refuses to inspect or remove the matching allocation.
	 * @remarks Idempotent. An identity that no longer matches removes nothing.
	 */
	destroy(): void
}

/** Represents the fields that together identify one allocated directory on its host. */
export interface ScratchIdentity {
	/** Holds the identifier of the device holding the directory, read as a bigint. */
	readonly device: bigint
	/** Holds the number of the directory's index node on that device, exact past 2^53. */
	readonly inode: bigint
	/** Holds the directory's creation time in nanoseconds. */
	readonly birth: bigint
}

/** Configures a scratch directory allocation. */
export interface ScratchOptions {
	/**
	 * Names the existing directory in which to create the allocation. Defaults to the host temporary
	 * directory. Allocation throws when this path is missing, a symbolic link, or not a directory.
	 */
	readonly parent?: string
	/**
	 * Holds the name fragment that starts the generated directory name. Allocation throws when this
	 * value contains `/` or `\`. Both are refused on every host, so the rule does not vary by host. A
	 * fragment carrying no separator is one path segment and cannot steer the allocation, so
	 * `release-0..2-` allocates.
	 */
	readonly prefix?: string
	/**
	 * Holds the files to write on allocation, keyed by path below the scratch directory. Allocation
	 * removes its directory and rethrows when a key resolves outside it or the host refuses a write.
	 */
	readonly files?: Readonly<Record<string, string>>
}

/** Configures a loopback projection over a server a test already bound. */
export interface LoopbackOptions {
	/**
	 * Holds the TCP port the server is bound to, as an integer from `1` through `65535`. Construction
	 * is required to supply it, resolves it with `resolveOptionFields` and `requiredOption`, and throws
	 * a `ContractError` when `options` is missing or invalid, or when `port` is missing, not an
	 * integer, or outside that range.
	 */
	readonly port: number
}

/** Holds a server a test owns, listening on an ephemeral loopback port until the test releases it. */
export interface LoopbackInterface {
	/**
	 * Names the `http` origin for the assigned port, without a trailing slash. A TLS server answers
	 * on the same port under `https`.
	 */
	readonly url: string
	/** Holds the ephemeral port the host assigned. */
	readonly port: number
	/**
	 * Drops every live connection on a server that carries `closeAllConnections`, stops listening, and
	 * releases the port.
	 *
	 * @remarks Idempotent. A plain `net.Server` waits for its open sockets to end.
	 */
	destroy(): Promise<void>
}

/** Holds a name-keyed cookie store a test drives one origin with, filled from real responses. */
export interface CookieJarInterface {
	/**
	 * Reports the `Cookie` request header naming every stored cookie, or `undefined` while the jar
	 * holds none.
	 */
	readonly header: string | undefined
	/**
	 * Reads one stored cookie value.
	 *
	 * @param name - The cookie name.
	 * @returns The stored value, or `undefined` when the jar holds no cookie of that name.
	 */
	read(name: string): string | undefined
	/**
	 * Applies every `Set-Cookie` field a response carries.
	 *
	 * @param response - The response whose `Set-Cookie` fields are applied.
	 * @returns Those fields unmodified, in the order the response carried them.
	 * @remarks Selection is by name alone. A field spelling `Max-Age=0` deletes its cookie and every
	 * other field stores or replaces one, so `Domain`, `Path`, `Expires`, and `Secure` are read past
	 * rather than honoured. A field carrying no `name=value` pair is read past too and still
	 * returned. Nothing outlives the jar.
	 */
	capture(response: Response): readonly string[]
}

/** Configures a source inventory read. */
export interface InventoryOptions {
	/** Lists the file extensions to include, each written with its leading dot. */
	readonly extensions?: readonly string[]
	/**
	 * Lists the root-relative path keys to exclude. A key excludes itself and every key below it,
	 * matched on whole segments, so `excluded` drops `excluded/file.ts` and keeps
	 * `excluded-other/file.ts`.
	 */
	readonly exclude?: readonly string[]
}

/**
 * Configures a client upgrade request.
 *
 * @remarks The time bounds and abort signal bound the wait for the server's answer, so a server
 * that accepts the connection and never answers ends the call rather than parking it.
 */
export interface UpgradeOptions extends WaitOptions {
	/** Names the request path, written with its leading slash. Defaults to `/`. */
	readonly path?: string
	/**
	 * Lists the subprotocol tokens the request offers. They are sent as one comma-separated
	 * `Sec-WebSocket-Protocol` field, and an empty or omitted list sends no field at all.
	 */
	readonly protocols?: readonly string[]
}

/**
 * Represents what one server did with a client upgrade request.
 *
 * @remarks `claimed` is the discriminant. The claimed arm carries `protocol`, the subprotocol the
 * server selected, which is `undefined` when it selected none; a claimed upgrade produced no plain
 * answer, so it carries no status and the `101` on the wire is deliberately not reported as one.
 * The refused arm carries `status`, the plain answer's status, and no subprotocol.
 */
export type UpgradeResult =
	| { readonly claimed: true; readonly protocol: string | undefined }
	| { readonly claimed: false; readonly status: number }

/** Names the terminal display mode for live progress narration. */
export type ProgressDisplayMode = 'auto' | 'tty' | 'line' | 'silent'

/** Views the writable stream surface consumed by live progress narration. */
export interface ProgressStreamInterface {
	/** Reports whether the stream targets an interactive terminal. */
	readonly isTTY?: boolean
	/** Holds the visible column width of the terminal stream when known. */
	readonly columns?: number
	/**
	 * Writes one formatted chunk to the underlying stream.
	 *
	 * @param chunk - The text to write.
	 * @returns True if the stream accepted the chunk without backpressure; false otherwise.
	 */
	write(chunk: string): boolean
}

/** Configures a {@link ProgressNarrator} instance. */
export interface ProgressNarratorOptions {
	/** Selects the terminal output mode. Default: `'auto'`. */
	readonly mode?: ProgressDisplayMode
	/** Supplies the writable output stream. Default: `process.stderr`. */
	readonly stream?: ProgressStreamInterface
	/** Supplies environment variables read when resolving display mode and color. Default: `process.env`. */
	readonly environment?: Readonly<Record<string, string | undefined>>
	/** Sets the heartbeat interval in milliseconds for non-TTY line mode. Default: `10_000`. */
	readonly heartbeat?: number
	/** Sets the duration threshold in milliseconds above which a slow warning is printed. Default: `5_000`. */
	readonly slow?: number
}

/** Configures a {@link ProgressReporter} instance. */
export interface ProgressReporterOptions extends ProgressNarratorOptions {
	/** Names an optional NDJSON output path that overrides Vitest `outputFile.progress` and tees alongside `ORKESTREL_PROGRESS_FILE` when distinct. An empty string counts as absent. */
	readonly file?: string
	/** If `true`, records ordinary console output as `console` events in the NDJSON stream; if `false`, buffers it only for failure diagnostics. Default: `false`. */
	readonly console?: boolean
}

/** Narrates live Vitest progress events to a terminal or line stream. */
export interface ProgressNarratorInterface {
	/**
	 * Processes one progress event and writes any resulting live output or diagnostics.
	 *
	 * @param event - The progress event to narrate.
	 */
	narrate(event: ProgressEvent): void
	/** Clears any active heartbeat timer and interactive status line, releasing resources. */
	destroy(): void
}

/** Configures how {@link renderProgressFailure} formats buffered steps, console output, and styling. */
export interface ProgressFailureOptions {
	/** Supplies redacted console lines attached to the failed case. */
	readonly console?: readonly string[]
	/** Supplies recent journey steps attached to the failed case. */
	readonly steps?: readonly string[]
	/** Enables terminal styling on failure headings when true. */
	readonly styled?: boolean
}

/** Configures how {@link renderProgressPulse} annotates active hooks and journey steps. */
export interface ProgressPulseOptions {
	/** Names the slowest active `beforeAll` or `afterAll` hook. */
	readonly hook?: string
	/** Names the most recent journey step on the slowest active case. */
	readonly step?: string
}

/** Configures how {@link renderProgressSummary} formats terminal styling. */
export interface ProgressSummaryOptions {
	/** Enables terminal styling on the run summary state when true. */
	readonly styled?: boolean
}

/** Filters console log writes routed through Vitest's `onConsoleLog` hook. */
export type ProgressConsoleFilter = (
	log: string,
	type: 'stdout' | 'stderr',
	entity: TestModule | TestCase | TestSuite | undefined,
) => boolean | void

/** Names the category a {@link ProgressSpanEvent} carries. */
export type ProgressSpanCategory = 'journey' | 'harness' | 'annotation' | 'stage'

/** Names the level a finished span sits at. */
export type ProgressScope = 'stage' | 'project' | 'module' | 'hook' | 'case' | 'step'

/** Represents one finished timed span of a run. */
export interface ProgressSpan {
	/** Names the span's level. */
	readonly scope: ProgressScope
	/** Names the Vitest project when known. */
	readonly project: string | undefined
	/** Holds the module path relative to the run's root when known. */
	readonly module: string | undefined
	/** Holds the formatted label naming the stage, project, module, hook, case, or step. */
	readonly name: string
	/** Holds the elapsed duration in milliseconds. */
	readonly duration: number
}

/** Configures how `renderProgressSpans` and `renderProgressDrift` filter and bound output. */
export interface ProgressSpanOptions {
	/** Keeps only spans whose `scope` appears in this list. Default: all scopes. */
	readonly scopes?: readonly ProgressScope[]
	/** Caps rendered entries per run or drift table. Default: `PROGRESS_SPAN_LIMIT`. */
	readonly limit?: number
}

/** Compares the summed duration of one span identity between an earlier and a later run. */
export interface ProgressDrift {
	/** Names the span's level. */
	readonly scope: ProgressScope
	/** Names the Vitest project when known. */
	readonly project: string | undefined
	/** Holds the module path relative to the run's root when known. */
	readonly module: string | undefined
	/** Holds the span label. */
	readonly name: string
	/** Holds the summed duration in milliseconds from the earlier span list, or `undefined` when absent. */
	readonly before: number | undefined
	/** Holds the summed duration in milliseconds from the later span list, or `undefined` when absent. */
	readonly after: number | undefined
	/** Holds `after - before` when both durations exist, or `undefined` when either side is absent. */
	readonly delta: number | undefined
	/** Holds `after / before` when both durations exist and `before > 0`, or `undefined` otherwise. */
	readonly ratio: number | undefined
}

/** Represents one error a progress line carries: its first message line and where it was thrown. */
export interface ProgressError {
	/** Holds the error's name and the first line of its message, stripped of terminal colour codes. */
	readonly message: string
	/**
	 * Names the first stack frame outside `node_modules` as `file:line:column`, relative to the run's
	 * root, or the first frame when every frame sits in `node_modules`. Absent when the error carries
	 * no parsed stack.
	 */
	readonly location?: string
	/** Holds the causal error's name and first message line when a serialized cause is present. */
	readonly cause?: string
	/** Holds the sanitized expected-versus-received diff when reported by Vitest. */
	readonly diff?: string
}

/** Names one module a run starts, under the project that runs it, as one Vitest specification. */
export interface ProgressSpecification {
	/** Names the Vitest project. */
	readonly project: string
	/** Holds the module path relative to the run's root. */
	readonly module: string
}

/** Represents the stamp every progress line carries. */
export interface ProgressStamp {
	/** Holds the milliseconds since the reporter was constructed, read from the monotonic clock. */
	readonly time: number
	/** Holds the id of the process that wrote the line. */
	readonly pid: number
}

/** Represents the line a reporter writes when Vitest initializes it. */
export interface ProgressInitEvent extends ProgressStamp {
	/** Names the line's event. */
	readonly event: 'init'
	/** Holds the format version the line stream follows. */
	readonly version: number
	/** Holds the wall-clock time of the line, in milliseconds since the Unix epoch. */
	readonly wall: number
	/** Holds the run's `bail` setting; `0` runs every case. */
	readonly bail: number
}

/** Represents the line a reporter writes when a run starts, listing the modules it runs. */
export interface ProgressStartEvent extends ProgressStamp {
	/** Names the line's event. */
	readonly event: 'start'
	/**
	 * Lists every module the run starts, in Vitest's order, mirroring the specifications Vitest passes
	 * `onTestRunStart`.
	 */
	readonly specifications: readonly ProgressSpecification[]
}

/** Represents the line a reporter writes when Vitest collects one module's cases. */
export interface ProgressCollectedEvent extends ProgressStamp {
	/** Names the line's event. */
	readonly event: 'collected'
	/** Names the Vitest project. */
	readonly project: string
	/** Holds the module path relative to the run's root. */
	readonly module: string
	/** Counts the collected cases whose mode is `run` or `only`, the cases the run plans to report. */
	readonly planned: number
	/** Lists the errors the module raised while it was collected. */
	readonly errors: readonly ProgressError[]
}

/** Represents the line a reporter writes when a planned case starts. */
export interface ProgressReadyEvent extends ProgressStamp {
	/** Names the line's event. */
	readonly event: 'ready'
	/** Names the Vitest project. */
	readonly project: string
	/** Holds Vitest's id for the case. */
	readonly id: string
	/** Holds the case's full name, its suites joined by ` > `. */
	readonly name: string
}

/** Names the state a case result reports, mirroring Vitest's `TestState`. */
export type ProgressCaseState = 'passed' | 'failed' | 'skipped' | 'pending'

/** Represents the line a reporter writes once for each planned case's result. */
export interface ProgressCaseEvent extends ProgressStamp {
	/** Names the line's event. */
	readonly event: 'case'
	/** Names the Vitest project. */
	readonly project: string
	/** Holds the module path relative to the run's root. */
	readonly module: string
	/** Holds Vitest's id for the case. */
	readonly id: string
	/** Holds the case's full name, its suites joined by ` > `. */
	readonly name: string
	/** Holds the case's result state. */
	readonly state: ProgressCaseState
	/** Holds how long the case ran, in whole milliseconds. Absent when Vitest reports no diagnostic. */
	readonly duration?: number
	/**
	 * Holds the wall-clock time the case started, in milliseconds since the Unix epoch. Absent when
	 * Vitest reports no diagnostic.
	 */
	readonly start?: number
	/** Holds how many times the case was retried. Omitted when zero. */
	readonly retries?: number
	/** Lists each error of a failed case. Absent unless the state is `failed`. */
	readonly errors?: readonly ProgressError[]
}

/** Represents the line a reporter writes each time Vitest cancels the run. */
export interface ProgressCancelEvent extends ProgressStamp {
	/** Names the line's event. */
	readonly event: 'cancel'
	/** Holds the reason Vitest's `onCancel` delivers, such as `test-failure` for a bail. */
	readonly reason: string
	/** Holds the wall-clock time of the line, in milliseconds since the Unix epoch. */
	readonly wall: number
}

/** Names the state a finished module reports, mirroring Vitest's `TestModuleState`. */
export type ProgressModuleState = 'passed' | 'failed' | 'skipped' | 'pending' | 'queued'

/** Represents the line a reporter writes when a module finishes. */
export interface ProgressModuleEvent extends ProgressStamp {
	/** Names the line's event. */
	readonly event: 'module'
	/** Names the Vitest project. */
	readonly project: string
	/** Holds the module path relative to the run's root. */
	readonly module: string
	/** Holds the module's final state. */
	readonly state: ProgressModuleState
	/** Holds how long the module ran, in whole milliseconds. */
	readonly duration: number
	/** Lists each hook or suite error recorded after module collection. Absent when none occurred. */
	readonly errors?: readonly ProgressError[]
}

/** Names why a run ended, mirroring Vitest's `TestRunEndReason`. */
export type ProgressEndReason = 'passed' | 'interrupted' | 'failed'

/** Represents the line a reporter writes when a run ends. */
export interface ProgressEndEvent extends ProgressStamp {
	/** Names the line's event. */
	readonly event: 'end'
	/** Holds why the run ended. */
	readonly reason: ProgressEndReason
	/** Holds the reporter's own time across every hook since it was initialized, in milliseconds. */
	readonly overhead: number
	/** Lists the errors Vitest reported outside any case. */
	readonly unhandled: readonly ProgressError[]
}

/** Represents a redacted console line recorded during a run. */
export interface ProgressConsoleEvent extends ProgressStamp {
	/** Names the line's event. */
	readonly event: 'console'
	/** Names the stream the line originated from. */
	readonly stream: 'stdout' | 'stderr'
	/** Holds the redacted message text. */
	readonly text: string
	/** Names the Vitest project when known. */
	readonly project?: string
	/** Holds the module path relative to the run's root when known. */
	readonly module?: string
	/** Holds Vitest's case id when known. */
	readonly id?: string
}

/** Represents a journey, harness, annotation, or stage span event emitted during a run. */
export interface ProgressSpanEvent extends ProgressStamp {
	/** Names the line's event. */
	readonly event: 'span'
	/** Names the span category. */
	readonly category: ProgressSpanCategory
	/** Holds the primary label for the span. */
	readonly label: string
	/** Holds the active phase name when present. */
	readonly phase?: string
	/** Holds the step description when present. */
	readonly step?: string
	/** Holds the span duration in milliseconds when measured. */
	readonly duration?: number
	/** Holds supplemental detail for the span when present. */
	readonly detail?: string
	/** Names the Vitest project when known. */
	readonly project?: string
	/** Holds the module path relative to the run's root when known. */
	readonly module?: string
	/** Holds Vitest's case id when known. */
	readonly id?: string
}

/** Represents a periodic heartbeat snapshot emitted during a long run. */
export interface ProgressHeartbeatEvent extends ProgressStamp {
	/** Names the line's event. */
	readonly event: 'heartbeat'
	/** Counts the cases settled so far. */
	readonly done: number
	/** Counts the planned cases collected so far. */
	readonly planned: number
	/** Counts the passing cases so far. */
	readonly passed: number
	/** Counts the failing cases so far. */
	readonly failed: number
	/** Counts the active running cases. */
	readonly active: number
	/** Names the slowest active case or hook when one is running. */
	readonly slowest?: string
}

/** Represents one line of a progress file, discriminated by `event`. */
export type ProgressEvent =
	| ProgressInitEvent
	| ProgressStartEvent
	| ProgressCollectedEvent
	| ProgressReadyEvent
	| ProgressCaseEvent
	| ProgressCancelEvent
	| ProgressModuleEvent
	| ProgressEndEvent
	| ProgressConsoleEvent
	| ProgressSpanEvent
	| ProgressHeartbeatEvent

/** Names a run's state as a reader sees it: `live` until its `end` line, then the end reason. */
export type ProgressState = 'live' | ProgressEndReason

/**
 * Names how a failure relates to the run's bail: `first` is the earliest failure, `bail` is a
 * failure past the bail setting whose result arrived or whose case ended after the first cancel, and
 * `later` is any other failure.
 */
export type ProgressRelation = 'first' | 'bail' | 'later'

/** Represents one project's tallies in a progress reading. */
export interface ProgressProject {
	/** Names the Vitest project. */
	readonly name: string
	/** Counts the cases the project's collected modules plan to report. */
	readonly planned: number
	/**
	 * Counts the cases that reported a settled result: passed, failed, or skipped, the cases a bail's
	 * cancel skipped included.
	 */
	readonly done: number
	/** Counts the cases that passed. */
	readonly passed: number
	/** Counts the cases that failed, the modules that failed to collect, and post-collection hook errors. */
	readonly failed: number
	/**
	 * Counts the planned cases that reported a skip at run time. Under a bail, Vitest reports a skip
	 * for the case a module is running when the cancel arrives and for each case left after it in
	 * that module, and gives a reporter nothing that tells them from a case that skipped itself.
	 */
	readonly skipped: number
	/**
	 * Counts the planned cases that reported a `pending` result, which Vitest gives each case a bail
	 * leaves in a module that was running no case when the cancel arrived.
	 */
	readonly pending: number
	/** Counts the modules the run started for the project. */
	readonly modules: number
	/** Counts the modules Vitest has collected for the project. */
	readonly collected: number
}

/** Represents a case that started and has not reported a result. */
export interface ProgressCase {
	/** Names the Vitest project. */
	readonly project: string
	/** Holds the case's full name. */
	readonly name: string
	/** Holds how long the case has been running, in milliseconds. */
	readonly duration: number
}

/** Represents one failed case, module collection failure, or module/suite hook error in a progress reading. */
export interface ProgressFailure {
	/** Names the Vitest project. */
	readonly project: string
	/** Holds the module path relative to the run's root. */
	readonly module: string
	/** Holds the case's full name, or `undefined` for a module collection or hook failure. */
	readonly name: string | undefined
	/** Holds the milliseconds since the reporter started at which the line was written. */
	readonly time: number
	/** Names how the failure relates to the run's bail. */
	readonly relation: ProgressRelation
	/** Holds the first error, or `undefined` when the line carried none. */
	readonly error: ProgressError | undefined
}

/** Represents the first cancel a run recorded. */
export interface ProgressCancel {
	/** Holds the reason Vitest delivered. */
	readonly reason: string
	/** Holds the milliseconds since the reporter started at which the cancel was written. */
	readonly time: number
}

/** Represents where one run stands, read from its progress lines. */
export interface ProgressRun {
	/** Holds the id of the process that wrote the run. */
	readonly pid: number
	/**
	 * Holds the wall-clock time of the `init` line that opens the run, in milliseconds since the Unix
	 * epoch, which tells apart runs one file holds.
	 */
	readonly wall: number
	/** Names the run's state. */
	readonly state: ProgressState
	/** Holds the run's `bail` setting; `0` runs every case. */
	readonly bail: number
	/** Holds the milliseconds the run has taken, up to its end or to the reading. */
	readonly elapsed: number
	/**
	 * Counts the cases that reported a settled result across every project, the cases a bail's cancel
	 * skipped included.
	 */
	readonly done: number
	/** Counts the cases the collected modules plan to report, across every project. */
	readonly planned: number
	/**
	 * True if the run started and every module it started has been collected, so `planned` is exact;
	 * false otherwise.
	 */
	readonly exact: boolean
	/**
	 * Holds the settled results per minute since the first case started, the cases a bail's cancel
	 * skipped included, or `undefined` before one.
	 */
	readonly rate: number | undefined
	/**
	 * Holds the estimated milliseconds left, or `undefined` after the run ended, before a rate exists,
	 * or while a module is still uncollected.
	 */
	readonly remaining: number | undefined
	/** Lists each project's tallies, in first-seen order. */
	readonly projects: readonly ProgressProject[]
	/** Lists the cases still running while the run is live, and none after it ends. */
	readonly running: readonly ProgressCase[]
	/** Holds the first cancel, or `undefined` when the run recorded none. */
	readonly cancel: ProgressCancel | undefined
	/** Lists the failed cases in result order. */
	readonly failures: readonly ProgressFailure[]
	/** Holds the reporter's own time from the `end` line, or `undefined` while the run is live. */
	readonly overhead: number | undefined
	/** Lists the errors Vitest reported outside any case, empty while the run is live. */
	readonly unhandled: readonly ProgressError[]
	/** Lists every finished span, slowest first. */
	readonly spans: readonly ProgressSpan[]
}

/** Represents the Vitest plugin that adds one progress reporter to every run naming a progress file. */
export interface ProgressPluginInterface {
	/** Names the plugin to Vite. */
	readonly name: string
	/**
	 * Replaces `'default'` or implicit `'minimal'` in `vitest.config.reporters` with
	 * `ProgressReporter`, or appends it when explicit reporters (including `--reporter=minimal`) run
	 * beside a progress file destination, adding nothing while `vitest.config.reporters` already
	 * holds a `ProgressReporter` from any copy of this package.
	 *
	 * @remarks Mirrors the `configureVitest` hook of a Vitest plugin, which Vitest calls once per
	 * project that carries the plugin and before it constructs the run's reporters.
	 */
	configureVitest(context: VitestPluginContext): void
}

/** Configures synchronous Node script execution. */
export interface NodeScriptOptions {
	/** Sets the working directory for the child Node process. */
	readonly directory?: string
	/** Passes command-line arguments after the script path. */
	readonly arguments?: readonly string[]
	/** Supplies the environment variables for the child process. */
	readonly environment?: Readonly<Record<string, string | undefined>>
	/** Provides standard input text written to the script before execution closes stdin. */
	readonly input?: string
	/** Caps script runtime in milliseconds before termination. */
	readonly timeout?: number
}

/** Carries exit metadata and decoded output captured from a Node script run. */
export interface NodeScriptResult {
	/** Holds the numeric exit status, or `undefined` when terminated by signal or spawn failure. */
	readonly status: number | undefined
	/** Holds the terminating signal name, or `undefined` when the process exited normally. */
	readonly signal: NodeJS.Signals | undefined
	/** Holds decoded UTF-8 standard output. */
	readonly stdout: string
	/** Holds decoded UTF-8 standard error. */
	readonly stderr: string
	/** Holds combined standard output followed by standard error. */
	readonly output: string
}

/** Views the child-process members needed to test exit state, kill a live process, and await its `exit` event. */
export interface ChildHandle {
	/** Reports the process exit code after it terminates normally, or `null` while running. */
	readonly exitCode: number | null
	/** Reports the terminating signal after it is signalled, or `null` while running. */
	readonly signalCode: NodeJS.Signals | null
	/** Holds the operating-system process identifier when spawned. */
	readonly pid?: number | undefined
	/**
	 * Subscribes a one-shot exit listener.
	 *
	 * @param event - The `'exit'` event name.
	 * @param listener - Callback invoked after the process exits.
	 */
	once(event: 'exit', listener: () => void): unknown
	/**
	 * Removes a previously registered exit listener.
	 *
	 * @param event - The `'exit'` event name.
	 * @param listener - Callback previously passed to `once`.
	 */
	off(event: 'exit', listener: () => void): unknown
	/**
	 * Sends a signal to the child process.
	 *
	 * @param signal - The POSIX signal or numeric signal code.
	 * @returns True if the signal was dispatched; false otherwise.
	 */
	kill(signal?: NodeJS.Signals | number): boolean
}

/** Holds a reading of the host's load: each processor's busy and total times, its memory, and this process's own processor time. */
export interface HostLoad {
	/** Holds, per logical processor, the milliseconds it spent busy and in all, since boot. */
	readonly processors: ReadonlyArray<readonly [busy: number, total: number]>
	/** Holds the free bytes of memory. */
	readonly free: number
	/** Holds the total bytes of memory. */
	readonly total: number
	/** Holds this process's resident bytes. */
	readonly resident: number
	/** Holds this process's user and system processor milliseconds. */
	readonly own: number
}

/**
 * Configures where one check's cached results live and what identity keys them.
 *
 * @remarks Entries live at `<root>/tmp/cache/<scope>/<key>.json`. Every key joins the scope; the
 * Node version, platform, and architecture; this package's version in the built layout; the bytes
 * of this package's modules (in the source layout the server helper and constants modules and every
 * `.ts` file in the server and core `tla` directories, in the built layout the server and core
 * bundles); this package's transitive `dependencies`; each tool with its transitive
 * `dependencies`; the named host variables; and the caller's parts. Each package joins as its
 * installed name, version, and lockfile integrity; tool files join by path, size, and modification
 * time, never by content. The key is read from disk at call time and describes the tool copies
 * resolved from `root`. An installed tool file edited in place with its size and modification time
 * preserved keeps its key. Anyone who can write `<root>/tmp/cache/<scope>` can plant a `<key>.json`
 * that a later call accepts, because the key derives from readable inputs and the entry embeds the
 * key; trust the cache directory like source.
 */
export interface CacheOptions {
	/** Names the cache directory below `tmp/cache`, written as one path segment. */
	readonly scope: string
	/**
	 * Lists the installed package names, resolved from `root`, whose version, transitive
	 * dependencies, and files outside `node_modules` join every key. Default: none.
	 */
	readonly tools?: readonly string[]
	/** Lists the host environment variable names whose values join every key. Default: none. */
	readonly variables?: readonly string[]
	/**
	 * Names the workspace directory holding `tmp/cache` and resolving `tools`; a relative path
	 * resolves from `process.cwd()`. Default: `process.cwd()`.
	 */
	readonly root?: string
	/** Caps the entries kept in the scope, removing the oldest first. Default: `CACHE_LIMIT`. */
	readonly limit?: number
	/**
	 * If `true`, reads and writes entries outside a release lifecycle script; if `false`, reads and
	 * writes nothing. Default: `true` only when `ORKESTREL_TEST_CACHE` equals `1` and the helper
	 * module resolves inside `node_modules`. npm resets `npm_lifecycle_event` for a nested `npm run`,
	 * so a `prepublishOnly` script that runs `npm test` reads `test`; unset `ORKESTREL_TEST_CACHE` in
	 * that script.
	 */
	readonly enabled?: boolean
	/**
	 * Supplies the environment variables read for `ORKESTREL_TEST_CACHE` and `npm_lifecycle_event`.
	 * A release lifecycle event in `process.env` refuses the cache as well. Default: `process.env`.
	 */
	readonly environment?: Readonly<Record<string, string | undefined>>
}

/** Represents one tool package file whose identity joins a cache key. */
export interface CacheFile {
	/** Holds the package-relative path, joined with `/`. */
	readonly path: string
	/** Holds the file size in bytes. */
	readonly size: number
	/** Holds the file's modification time in milliseconds since the Unix epoch. */
	readonly mtime: number
}

/** Represents one module file of this package whose content joins a cache key. */
export interface CacheModule {
	/** Holds the real path of the file. */
	readonly path: string
	/** Holds the lowercase hexadecimal SHA-256 digest of the file's bytes. */
	readonly digest: string
}

/** Represents one installed package whose name, version, and integrity join a cache key. */
export interface CachePackage {
	/** Names the package as its dependent declares it. */
	readonly name: string
	/** Holds the installed `package.json` version. */
	readonly version: string
	/** Holds the `integrity` npm's hidden lockfile lists for the installed copy; absent when unlisted. */
	readonly integrity?: string
}

/** Represents one installed tool package whose identity joins a cache key. */
export interface CacheTool extends CachePackage {
	/** Lists every package the tool's `dependencies` reach, sorted by name and version. */
	readonly dependencies: readonly CachePackage[]
	/** Lists every file in the package outside `node_modules`, sorted by path. */
	readonly files: readonly CacheFile[]
}

/** Represents every input one cache key digests. */
export interface CacheIdentity {
	/** Names the cache directory below `tmp/cache`. */
	readonly scope: string
	/** Holds the Node version, as `process.version` reports it. */
	readonly node: string
	/** Holds this package's `package.json` version in the built layout; absent in the source layout. */
	readonly version?: string
	/** Names the host platform, as `process.platform` reports it. */
	readonly platform: string
	/** Names the processor architecture, as `process.arch` reports it. */
	readonly arch: string
	/** Lists every package this package's own `dependencies` reach, sorted by name and version. */
	readonly dependencies: readonly CachePackage[]
	/** Lists each tool package in the order `CacheOptions.tools` names them. */
	readonly tools: readonly CacheTool[]
	/** Lists this package's own module files, sorted by path. */
	readonly modules: readonly CacheModule[]
	/** Maps each named host environment variable to its value, absent when it is unset. */
	readonly variables: Readonly<Record<string, string | undefined>>
	/** Lists the caller's inputs, in order. */
	readonly parts: readonly string[]
}
