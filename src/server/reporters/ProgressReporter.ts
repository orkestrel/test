import type { TestAnnotation, UserConsoleLog } from 'vitest'
import type {
	ReportedHookContext,
	Reporter,
	SerializedError,
	TestCase,
	TestModule,
	TestRunEndReason,
	TestSpecification,
	TestSuite,
	Vitest,
} from 'vitest/node'
import type {
	ProgressError,
	ProgressEvent,
	ProgressNarratorInterface,
	ProgressReporterOptions,
	ProgressSpanEvent,
	ProgressStamp,
} from '../types.js'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { performance } from 'node:perf_hooks'
import { attempt, isNumber, isRecord, isString } from '@orkestrel/contract'
import { PROGRESS_BRAND, PROGRESS_TRACE_PREFIX, PROGRESS_VERSION } from '../constants.js'
import {
	extractProgressError,
	installProgressConsole,
	matchesPlannedCase,
	matchesProgressReporter,
	normalizeProgressPath,
	redactProgressText,
	resolveProgressPaths,
} from '../helpers.js'
import { ProgressNarrator } from './ProgressNarrator.js'

/**
 * Narrates live Vitest run progress to an interactive terminal or plain line stream and optionally
 * appends structured NDJSON run events to `options.file` or `--outputFile.progress`, teeing
 * alongside `ORKESTREL_PROGRESS_FILE` when distinct.
 *
 * @remarks Only the first instance in `vitest.config.reporters` activates; a later instance in the
 * same Vitest writes nothing, so a run is never counted or narrated twice. Each instance carries the
 * `PROGRESS_BRAND` brand, so an instance from another copy of this package counts as earlier.
 *
 * @example
 * ```ts
 * import { defineConfig } from 'vitest/config'
 * import { ProgressReporter } from '@orkestrel/test/server'
 *
 * export default defineConfig({
 * 	test: {
 * 		reporters: [new ProgressReporter()],
 * 		outputFile: { progress: 'tmp/runs/progress.jsonl' },
 * 	},
 * })
 * ```
 */
export class ProgressReporter implements Reporter {
	readonly #origin = performance.now()
	readonly #options: ProgressReporterOptions | undefined
	readonly #listener: (reason: string) => void
	readonly #planned = new WeakSet<TestCase>()
	readonly #cases = new Map<string, { readonly project: string; readonly module: string }>()
	readonly #hooks = new WeakMap<TestSuite | TestModule, number>()
	readonly #collectedErrors = new WeakMap<TestModule, number>()
	#narrator: ProgressNarratorInterface | undefined = undefined
	#state:
		| { readonly phase: 'idle' }
		| { readonly phase: 'suppressed' }
		| {
				readonly phase: 'active'
				readonly vitest: Vitest
				readonly paths: readonly string[]
		  } = { phase: 'idle' }
	#overhead = 0

	constructor(options?: ProgressReporterOptions) {
		this.#options = options
		this.#listener = this.#cancel.bind(this)
		Object.defineProperty(this, PROGRESS_BRAND, { value: this })
	}

	/**
	 * Binds the reporter to one Vitest run, activating it only when no earlier progress reporter holds the run.
	 *
	 * @example
	 * ```ts
	 * const reporter = new ProgressReporter()
	 * reporter.onInit(vitest)
	 * ```
	 */
	onInit(vitest: Vitest): void {
		this.#measure(() => {
			// Every instance in one Vitest shares the run, so only the first writes and narrates.
			const writer = vitest.config.reporters.find((entry) => matchesProgressReporter(entry))
			if (writer !== undefined && writer !== this) {
				this.#narrator?.destroy()
				this.#narrator = undefined
				this.#state = { phase: 'suppressed' }
				return
			}
			const environment = this.#options?.environment ?? process.env
			const paths = resolveProgressPaths(
				vitest.config.root,
				vitest.config.outputFile,
				this.#options,
			)
			for (const destination of paths) mkdirSync(dirname(destination), { recursive: true })
			installProgressConsole(vitest.config)
			this.#narrator?.destroy()
			this.#narrator = new ProgressNarrator({
				environment,
				...(this.#options?.mode === undefined ? {} : { mode: this.#options.mode }),
				...(this.#options?.stream === undefined ? {} : { stream: this.#options.stream }),
				...(this.#options?.heartbeat === undefined ? {} : { heartbeat: this.#options.heartbeat }),
				...(this.#options?.slow === undefined ? {} : { slow: this.#options.slow }),
			})
			this.#state = { phase: 'active', vitest, paths }
			this.#emit({
				event: 'init',
				version: PROGRESS_VERSION,
				wall: Date.now(),
				bail: vitest.config.bail ?? 0,
				...this.#stamp(),
			})
		})
	}

	/**
	 * Registers the run's cancel listener when a module is queued.
	 *
	 * @remarks Vitest clears its cancel listeners after `onTestRunStart`, so each run registers on its
	 * queued modules; the listener set holds one copy of the bound listener.
	 *
	 * @example
	 * ```ts
	 * reporter.onTestModuleQueued()
	 * ```
	 */
	onTestModuleQueued(): void {
		if (this.#state.phase === 'active') this.#state.vitest.onCancel(this.#listener)
	}

	/**
	 * Records the run's start with each specification's project and module.
	 *
	 * @example
	 * ```ts
	 * reporter.onTestRunStart(specifications)
	 * ```
	 */
	onTestRunStart(specifications: readonly TestSpecification[]): void {
		this.#measure(() => {
			this.#emit({
				event: 'start',
				specifications: specifications.map((specification) => ({
					project: specification.project.name,
					module: this.#relative(specification.moduleId),
				})),
				...this.#stamp(),
			})
		})
	}

	/**
	 * Records the cases one collected module plans, with its collection errors.
	 *
	 * @example
	 * ```ts
	 * reporter.onTestModuleCollected(module)
	 * ```
	 */
	onTestModuleCollected(module: TestModule): void {
		this.#measure(() => {
			// A name filter leaves its removed cases collected with mode `skip`, and Vitest still
			// readies and reports them, so only the cases planned here are ever written.
			const project = module.project.name
			const relativeModule = this.#relative(module.moduleId)
			const planned = [...module.children.allTests()].filter((test) => matchesPlannedCase(test))
			for (const test of planned) {
				this.#planned.add(test)
				this.#cases.set(test.id, { project, module: relativeModule })
			}
			const collectedErrors = module.errors()
			this.#collectedErrors.set(module, collectedErrors.length)
			this.#emit({
				event: 'collected',
				project,
				module: relativeModule,
				planned: planned.length,
				errors: collectedErrors.map((error) => this.#error(error)),
				...this.#stamp(),
			})
		})
	}

	/**
	 * Records that one planned case is ready to run.
	 *
	 * @example
	 * ```ts
	 * reporter.onTestCaseReady(test)
	 * ```
	 */
	onTestCaseReady(test: TestCase): void {
		this.#measure(() => {
			if (!this.#planned.has(test)) return
			this.#cases.set(test.id, {
				project: test.project.name,
				module: this.#relative(test.module.moduleId),
			})
			this.#emit({
				event: 'ready',
				project: test.project.name,
				id: test.id,
				name: test.fullName,
				...this.#stamp(),
			})
		})
	}

	/**
	 * Records one case annotation as a span.
	 *
	 * @example
	 * ```ts
	 * reporter.onTestCaseAnnotate(test, annotation)
	 * ```
	 */
	onTestCaseAnnotate(test: TestCase, annotation: TestAnnotation): void {
		this.#measure(() => {
			if (this.#state.phase !== 'active') return
			this.#emit({
				event: 'span',
				category: 'annotation',
				label: annotation.type,
				detail: annotation.message,
				project: test.project.name,
				module: this.#relative(test.module.moduleId),
				id: test.id,
				...this.#stamp(),
			})
		})
	}

	/**
	 * Opens a span for a `beforeAll` or `afterAll` hook.
	 *
	 * @example
	 * ```ts
	 * reporter.onHookStart(hook)
	 * ```
	 */
	onHookStart(hook: ReportedHookContext): void {
		this.#measure(() => {
			if (this.#state.phase !== 'active') return
			if (hook.name !== 'beforeAll' && hook.name !== 'afterAll') return
			this.#hooks.set(hook.entity, performance.now())
			const project = hook.entity.project.name
			const modulePath =
				hook.entity.type === 'module'
					? this.#relative(hook.entity.moduleId)
					: this.#relative(hook.entity.module.moduleId)
			const detail = hook.entity.type === 'suite' ? hook.entity.name : modulePath
			this.#emit({
				event: 'span',
				category: 'harness',
				label: hook.name,
				phase: 'start',
				detail,
				project,
				module: modulePath,
				...this.#stamp(),
			})
		})
	}

	/**
	 * Closes the span of a `beforeAll` or `afterAll` hook with its duration.
	 *
	 * @example
	 * ```ts
	 * reporter.onHookEnd(hook)
	 * ```
	 */
	onHookEnd(hook: ReportedHookContext): void {
		this.#measure(() => {
			if (this.#state.phase !== 'active') return
			if (hook.name !== 'beforeAll' && hook.name !== 'afterAll') return
			const started = this.#hooks.get(hook.entity)
			this.#hooks.delete(hook.entity)
			const duration = started === undefined ? undefined : Math.round(performance.now() - started)
			const project = hook.entity.project.name
			const modulePath =
				hook.entity.type === 'module'
					? this.#relative(hook.entity.moduleId)
					: this.#relative(hook.entity.module.moduleId)
			const detail = hook.entity.type === 'suite' ? hook.entity.name : modulePath
			this.#emit({
				event: 'span',
				category: 'harness',
				label: hook.name,
				phase: 'end',
				...(duration === undefined ? {} : { duration }),
				detail,
				project,
				module: modulePath,
				...this.#stamp(),
			})
		})
	}

	/**
	 * Records a test's console output, and the journey traces among it as spans.
	 *
	 * @example
	 * ```ts
	 * reporter.onUserConsoleLog(log)
	 * ```
	 */
	onUserConsoleLog(log: UserConsoleLog): void {
		this.#measure(() => {
			if (this.#state.phase !== 'active') return
			const known = log.taskId === undefined ? undefined : this.#cases.get(log.taskId)
			const ordinary: string[] = []
			for (const line of log.content.split(/\r?\n/u)) {
				if (line.startsWith(PROGRESS_TRACE_PREFIX)) {
					const parsed = attempt<unknown>(() =>
						JSON.parse(line.slice(PROGRESS_TRACE_PREFIX.length)),
					)
					if (!parsed.success || !isRecord(parsed.value)) continue
					const payload = parsed.value
					const category = payload.category
					const label = payload.label
					if ((category !== 'journey' && category !== 'harness') || !isString(label)) continue
					const span: ProgressSpanEvent = {
						event: 'span',
						category,
						label,
						...(isString(payload.phase) ? { phase: payload.phase } : {}),
						...(isString(payload.step) ? { step: payload.step } : {}),
						...(isNumber(payload.duration) ? { duration: payload.duration } : {}),
						...(isString(payload.detail) ? { detail: payload.detail } : {}),
						...(known === undefined ? {} : { project: known.project, module: known.module }),
						...(log.taskId === undefined ? {} : { id: log.taskId }),
						...this.#stamp(),
					}
					this.#emit(span)
					continue
				}
				if (line.length > 0) ordinary.push(line)
			}
			if (ordinary.length > 0) {
				const text = redactProgressText(ordinary.join('\n'))
				const filter = this.#state.vitest.config.onConsoleLog
				if (filter !== undefined) {
					const task =
						log.taskId === undefined ? undefined : this.#state.vitest.state.idMap.get(log.taskId)
					const entity =
						task === undefined ? undefined : this.#state.vitest.state.getReportedEntity(task)
					if (filter(ordinary.join('\n'), log.type, entity) === false) return
				}
				this.#emit({
					event: 'console',
					stream: log.type,
					text,
					...(known === undefined ? {} : { project: known.project, module: known.module }),
					...(log.taskId === undefined ? {} : { id: log.taskId }),
					...this.#stamp(),
				})
			}
		})
	}

	/**
	 * Records one planned case's final state, timing, retries, and errors.
	 *
	 * @example
	 * ```ts
	 * reporter.onTestCaseResult(test)
	 * ```
	 */
	onTestCaseResult(test: TestCase): void {
		this.#measure(() => {
			// A case a bail cuts off reports its result twice; the first report takes it off the plan.
			if (!this.#planned.delete(test)) return
			const result = test.result()
			const diagnostic = test.diagnostic()
			const retries = diagnostic?.retryCount
			this.#emit({
				event: 'case',
				project: test.project.name,
				module: this.#relative(test.module.moduleId),
				id: test.id,
				name: test.fullName,
				state: result.state,
				...(diagnostic === undefined
					? {}
					: { duration: Math.round(diagnostic.duration), start: Math.round(diagnostic.startTime) }),
				...(retries !== undefined && retries > 0 ? { retries } : {}),
				...(result.state === 'failed'
					? { errors: result.errors.map((error) => this.#error(error)) }
					: {}),
				...this.#stamp(),
			})
			this.#cases.delete(test.id)
		})
	}

	/**
	 * Records one module's final state, duration, and hook errors.
	 *
	 * @example
	 * ```ts
	 * reporter.onTestModuleEnd(module)
	 * ```
	 */
	onTestModuleEnd(module: TestModule): void {
		this.#measure(() => {
			const prior = this.#collectedErrors.get(module) ?? 0
			const hookErrors = [
				...module.errors().slice(prior),
				...[...module.children.allSuites()].flatMap((suite) => suite.errors()),
			].map((error) => this.#error(error))
			this.#emit({
				event: 'module',
				project: module.project.name,
				module: this.#relative(module.moduleId),
				state: module.state(),
				duration: Math.round(module.diagnostic().duration),
				...(hookErrors.length > 0 ? { errors: hookErrors } : {}),
				...this.#stamp(),
			})
		})
	}

	/**
	 * Records the run's end with its reason and unhandled errors, and releases the narrator.
	 *
	 * @remarks The first parameter only holds the position Vitest passes the modules in.
	 *
	 * @example
	 * ```ts
	 * reporter.onTestRunEnd([], [], 'passed')
	 * ```
	 */
	onTestRunEnd(
		_modules: readonly TestModule[],
		unhandled: readonly SerializedError[],
		reason: TestRunEndReason,
	): void {
		try {
			const errors = unhandled.map((error) => this.#error(error))
			this.#emit({
				event: 'end',
				reason,
				overhead: Math.round(this.#overhead * 100) / 100,
				unhandled: errors,
				...this.#stamp(),
			})
		} finally {
			this.#narrator?.destroy()
			this.#narrator = undefined
		}
	}

	#cancel(reason: string): void {
		this.#measure(() => {
			this.#emit({ event: 'cancel', reason, wall: Date.now(), ...this.#stamp() })
		})
	}

	#error(error: SerializedError): ProgressError {
		return extractProgressError(
			error,
			this.#state.phase === 'active' ? this.#state.vitest.config.root : process.cwd(),
		)
	}

	#relative(file: string): string {
		return normalizeProgressPath(
			file,
			this.#state.phase === 'active' ? this.#state.vitest.config.root : process.cwd(),
		)
	}

	#stamp(): ProgressStamp {
		return { time: Math.round(performance.now() - this.#origin), pid: process.pid }
	}

	#measure(work: () => void): void {
		const begin = performance.now()
		try {
			work()
		} finally {
			this.#overhead += performance.now() - begin
		}
	}

	#emit(event: ProgressEvent): void {
		if (this.#state.phase !== 'active') return
		this.#narrator?.narrate(event)
		if (event.event === 'console' && this.#options?.console !== true) return
		if (this.#state.paths.length === 0) return
		const line = `${JSON.stringify(event)}\n`
		for (const destination of this.#state.paths) appendFileSync(destination, line)
	}
}
