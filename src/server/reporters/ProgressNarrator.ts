import type { StylerInterface } from '@orkestrel/console'
import type {
	ProgressCaseEvent,
	ProgressCollectedEvent,
	ProgressDisplayMode,
	ProgressEndEvent,
	ProgressFailure,
	ProgressHeartbeatEvent,
	ProgressNarratorInterface,
	ProgressNarratorOptions,
	ProgressProject,
	ProgressRelation,
	ProgressRun,
	ProgressSpanEvent,
	ProgressStreamInterface,
} from '../types.js'
import { performance } from 'node:perf_hooks'
import { createStyler, renderBar } from '@orkestrel/console'
import { checkBounds } from '@src/core'
import {
	PROGRESS_CONSOLE_LIMIT,
	PROGRESS_HEARTBEAT_INTERVAL_MS,
	PROGRESS_SLOW_THRESHOLD_MS,
	PROGRESS_STEP_LIMIT,
	PROGRESS_TTY_INTERVAL_MS,
} from '../constants.js'
import {
	redactProgressText,
	renderDuration,
	renderProgressFailure,
	renderProgressPulse,
	renderProgressSummary,
	resolveProgressMode,
} from '../helpers.js'

/**
 * Narrates live Vitest progress events to a terminal or line stream.
 *
 * @remarks
 * Writes to `process.stderr` by default so `process.stdout` remains clean for machine-readable
 * reporters. In `'tty'` mode, updates an in-place progress bar throttled to at least 100 ms and
 * clears the bar before printing permanent lines. In `'line'` mode, writes plain ASCII lines with
 * zero carriage returns or ANSI codes: collection totals, immediate failure-first diagnostics, slow
 * test warnings, `unref()`ed periodic heartbeats, per-project completion lines, and the final
 * summary. In `'silent'` mode, writes nothing and starts no timer.
 *
 * @example
 * ```ts
 * import { ProgressNarrator } from '@orkestrel/test/server'
 *
 * const chunks: string[] = []
 * const narrator = new ProgressNarrator({
 * 	mode: 'line',
 * 	stream: { write: (chunk) => chunks.push(chunk) > 0 },
 * })
 * narrator.narrate({ event: 'init', version: 2, wall: 1_000, bail: 0, time: 0, pid: 1 })
 * narrator.narrate({ event: 'end', reason: 'passed', overhead: 0.5, unhandled: [], time: 100, pid: 1 })
 * narrator.destroy()
 * ```
 */
export class ProgressNarrator implements ProgressNarratorInterface {
	readonly #stream: ProgressStreamInterface
	readonly #mode: Exclude<ProgressDisplayMode, 'auto'>
	readonly #styled: boolean
	readonly #styler: StylerInterface
	readonly #heartbeat: number
	readonly #slow: number
	readonly #origin = performance.now()
	readonly #active = new Map<
		string,
		{ readonly project: string; readonly name: string; readonly startedAt: number }
	>()
	readonly #hooks = new Map<string, { readonly label: string; readonly startedAt: number }>()
	readonly #console = new Map<
		string,
		{ readonly lines: readonly string[]; readonly length: number }
	>()
	readonly #steps = new Map<string, readonly string[]>()
	readonly #lastStep = new Map<string, string>()
	readonly #slowWarned = new Set<string>()
	readonly #projects = new Map<
		string,
		{ readonly progress: ProgressProject; readonly finished: number }
	>()
	#failures: readonly ProgressFailure[] = []
	#timer: ReturnType<typeof setInterval> | undefined = undefined
	#bail = 0
	#initWall = 0
	#initTime = 0
	#pid = process.pid
	#done = 0
	#planned = 0
	#passed = 0
	#failed = 0
	#cancelled = false
	#firstCaseTime: number | undefined = undefined
	#triggerCaseId: string | undefined = undefined
	#collectionPrinted = false
	#ttyLast = 0
	#ttyDirty = false
	#ttyRendered = false
	#destroyed = false

	constructor(options?: ProgressNarratorOptions) {
		const heartbeat = options?.heartbeat ?? PROGRESS_HEARTBEAT_INTERVAL_MS
		const slow = options?.slow ?? PROGRESS_SLOW_THRESHOLD_MS
		checkBounds('Heartbeat', heartbeat, 0)
		checkBounds('Slow', slow, 0)
		this.#stream = options?.stream ?? process.stderr
		const environment = options?.environment ?? process.env
		this.#mode = resolveProgressMode(options?.mode, this.#stream, environment)
		this.#styled =
			this.#mode === 'tty' && (environment.NO_COLOR === undefined || environment.NO_COLOR === '')
		this.#styler = createStyler({ enabled: this.#styled })
		this.#heartbeat = heartbeat
		this.#slow = slow
	}

	narrate(event: Parameters<ProgressNarratorInterface['narrate']>[0]): void {
		if (this.#destroyed || this.#mode === 'silent') return
		if (event.event === 'init') {
			this.#pid = event.pid
			this.#bail = event.bail
			this.#initWall = event.wall
			this.#initTime = event.time
			this.#armHeartbeat()
			return
		}
		if (event.event === 'start') {
			for (const specification of event.specifications) {
				this.#updateProject(specification.project, (entry) => ({
					...entry,
					progress: { ...entry.progress, modules: entry.progress.modules + 1 },
				}))
			}
			return
		}
		if (event.event === 'collected') {
			this.#onCollected(event)
			return
		}
		if (event.event === 'ready') {
			this.#active.set(event.id, {
				project: event.project,
				name: event.name,
				startedAt: event.time,
			})
			this.#renderTTY(false)
			return
		}
		if (event.event === 'console') {
			if (event.id !== undefined) this.#bufferConsole(event.id, event.text)
			return
		}
		if (event.event === 'span') {
			this.#onSpan(event)
			return
		}
		if (event.event === 'cancel') {
			if (!this.#cancelled) {
				this.#cancelled = true
			}
			return
		}
		if (event.event === 'case') {
			this.#onCase(event)
			return
		}
		if (event.event === 'module') {
			const moduleErrors = event.errors ?? []
			if (moduleErrors.length > 0) {
				this.#failed += moduleErrors.length
				for (const error of moduleErrors) {
					const failure: ProgressFailure = {
						project: event.project,
						module: event.module,
						name: undefined,
						time: event.time,
						relation: this.#classifyFailure(false),
						error,
					}
					this.#failures = [...this.#failures, failure]
					this.#writePermanent(`${renderProgressFailure(failure, { styled: this.#styled })}\n`)
				}
			}
			const updated = this.#updateProject(event.project, (entry) => ({
				...entry,
				progress: {
					...entry.progress,
					failed: entry.progress.failed + moduleErrors.length,
				},
				finished: entry.finished + 1,
			}))
			if (updated.progress.modules > 0 && updated.finished === updated.progress.modules) {
				const project = redactProgressText(event.project).replaceAll(/\n+/gu, ' ')
				this.#writePermanent(
					`  [${project}] ${updated.progress.done}/${updated.progress.planned} done: ${updated.progress.passed} passed, ${updated.progress.failed} failed, ${updated.progress.skipped} skipped${updated.progress.pending > 0 ? `, ${updated.progress.pending} pending` : ''}\n`,
				)
			}
			return
		}
		if (event.event === 'heartbeat') {
			if (this.#mode === 'line') this.#writePermanent(`${renderProgressPulse(event)}\n`)
			else this.#renderTTY(true)
			return
		}
		this.#onEnd(event)
	}

	destroy(): void {
		if (this.#destroyed) return
		this.#destroyed = true
		this.#stopHeartbeat()
		this.#clearTTY()
	}

	#updateProject(
		name: string,
		transform: (entry: { readonly progress: ProgressProject; readonly finished: number }) => {
			readonly progress: ProgressProject
			readonly finished: number
		},
	): { readonly progress: ProgressProject; readonly finished: number } {
		const existing = this.#projects.get(name) ?? {
			progress: {
				name,
				planned: 0,
				done: 0,
				passed: 0,
				failed: 0,
				skipped: 0,
				pending: 0,
				modules: 0,
				collected: 0,
			},
			finished: 0,
		}
		const updated = transform(existing)
		this.#projects.set(name, updated)
		return updated
	}

	#onCollected(event: ProgressCollectedEvent): void {
		this.#updateProject(event.project, (entry) => ({
			...entry,
			progress: {
				...entry.progress,
				collected: entry.progress.collected + 1,
				planned: entry.progress.planned + event.planned,
				failed: entry.progress.failed + (event.errors.length > 0 ? 1 : 0),
			},
		}))
		this.#planned += event.planned
		if (event.errors.length > 0) {
			this.#failed += 1
			const failure: ProgressFailure = {
				project: event.project,
				module: event.module,
				name: undefined,
				time: event.time,
				relation: this.#classifyFailure(false),
				error: event.errors[0],
			}
			this.#failures = [...this.#failures, failure]
			this.#writePermanent(`${renderProgressFailure(failure, { styled: this.#styled })}\n`)
		}
		if (
			this.#mode === 'line' &&
			!this.#collectionPrinted &&
			this.#projects.size > 0 &&
			[...this.#projects.values()].every(
				(entry) => entry.progress.modules > 0 && entry.progress.collected >= entry.progress.modules,
			)
		) {
			this.#collectionPrinted = true
			const count = this.#projects.size
			this.#writePermanent(
				`collected ${this.#planned} ${this.#planned === 1 ? 'case' : 'cases'} across ${count} ${count === 1 ? 'project' : 'projects'}\n`,
			)
		}
		this.#renderTTY(false)
	}

	#onSpan(event: ProgressSpanEvent): void {
		if (event.category === 'journey' && event.id !== undefined) {
			const prefix = event.phase === undefined ? '' : `[${event.phase}] `
			const detail = event.detail === undefined ? '' : ` -> ${event.detail}`
			const text = `${prefix}${event.step ?? event.label}${detail}`
			this.#lastStep.set(event.id, text)
			const buffer = this.#steps.get(event.id) ?? []
			this.#steps.set(event.id, [...buffer, text].slice(-PROGRESS_STEP_LIMIT))
			return
		}
		if (event.category === 'harness') {
			const key = `${event.project ?? ''}\0${event.module ?? ''}\0${event.label}\0${event.detail ?? ''}`
			if (event.phase === 'start') {
				this.#hooks.set(key, {
					label: `${event.label} ${event.detail ?? event.module ?? ''}`.trim(),
					startedAt: event.time,
				})
			} else if (event.phase === 'end') {
				this.#hooks.delete(key)
			}
		}
	}

	#onCase(event: ProgressCaseEvent): void {
		this.#active.delete(event.id)
		if (event.state !== 'pending') {
			this.#done += 1
			if (this.#firstCaseTime === undefined) {
				this.#firstCaseTime = event.time - (event.duration ?? 0)
			}
		}
		if (event.state === 'passed') {
			this.#passed += 1
		} else if (event.state === 'failed') {
			this.#failed += 1
		}
		this.#updateProject(event.project, (entry) => ({
			...entry,
			progress: {
				...entry.progress,
				done: entry.progress.done + (event.state === 'pending' ? 0 : 1),
				passed: entry.progress.passed + (event.state === 'passed' ? 1 : 0),
				failed: entry.progress.failed + (event.state === 'failed' ? 1 : 0),
				skipped: entry.progress.skipped + (event.state === 'skipped' ? 1 : 0),
				pending: entry.progress.pending + (event.state === 'pending' ? 1 : 0),
			},
		}))

		if (
			event.duration !== undefined &&
			event.duration > this.#slow &&
			!this.#slowWarned.has(event.id)
		) {
			this.#slowWarned.add(event.id)
			const project = redactProgressText(event.project).replaceAll(/\n+/gu, ' ')
			const module = redactProgressText(event.module).replaceAll(/\n+/gu, ' ')
			const name = redactProgressText(event.name).replaceAll(/\n+/gu, ' ')
			this.#writePermanent(
				`  SLOW ${renderDuration(event.duration)} [${project}] ${module} > ${name}\n`,
			)
		}

		if (event.state === 'failed') {
			const isTrigger = this.#triggerCaseId === undefined
			if (isTrigger) this.#triggerCaseId = event.id
			const failure: ProgressFailure = {
				project: event.project,
				module: event.module,
				name: event.name,
				time: event.time,
				relation: this.#classifyFailure(isTrigger),
				error: event.errors?.[0],
			}
			this.#failures = [...this.#failures, failure]
			const consoleLines = this.#console.get(event.id)?.lines
			const steps = this.#steps.get(event.id)
			this.#writePermanent(
				`${renderProgressFailure(failure, {
					...(consoleLines === undefined ? {} : { console: consoleLines }),
					...(steps === undefined ? {} : { steps }),
					styled: this.#styled,
				})}\n`,
			)
		}

		this.#console.delete(event.id)
		this.#steps.delete(event.id)
		this.#lastStep.delete(event.id)
		this.#renderTTY(false)
	}

	#onEnd(event: ProgressEndEvent): void {
		this.#stopHeartbeat()
		this.#clearTTY()
		for (const error of event.unhandled) {
			const message = redactProgressText(error.message).replaceAll(/\n+/gu, ' ')
			const location =
				error.location === undefined
					? ''
					: `\n    at ${redactProgressText(error.location).replaceAll(/\n+/gu, ' ')}`
			this.#writePermanent(`  UNHANDLED\n    ${message}${location}\n`)
		}
		const projects: readonly ProgressProject[] = [...this.#projects.values()].map(
			(entry) => entry.progress,
		)
		const exact =
			projects.length > 0 &&
			projects.every((project) => project.modules > 0 && project.collected >= project.modules)
		const span = this.#firstCaseTime === undefined ? 0 : event.time - this.#firstCaseTime
		const rate = this.#done > 0 && span > 0 ? (this.#done / span) * 60_000 : undefined
		const run: ProgressRun = {
			pid: this.#pid,
			wall: this.#initWall,
			state: event.reason,
			bail: this.#bail,
			elapsed: event.time - this.#initTime,
			done: this.#done,
			planned: this.#planned,
			exact,
			rate,
			remaining: undefined,
			projects,
			running: [],
			cancel: undefined,
			failures: this.#failures,
			overhead: event.overhead,
			unhandled: event.unhandled,
			spans: [],
		}
		this.#writePermanent(`${renderProgressSummary(run, { styled: this.#styled })}\n`)
	}

	#classifyFailure(isTrigger: boolean): ProgressRelation {
		const order = this.#failures.length
		if (order === 0) return 'first'
		if (order < this.#bail || (this.#bail > 0 && isTrigger) || !this.#cancelled) {
			return 'later'
		}
		return 'bail'
	}

	#bufferConsole(id: string, raw: string): void {
		const cleaned = redactProgressText(raw).trimEnd()
		if (cleaned.length === 0) return
		const entry = this.#console.get(id) ?? { lines: [], length: 0 }
		const clipped =
			cleaned.length > PROGRESS_CONSOLE_LIMIT
				? cleaned.slice(cleaned.length - PROGRESS_CONSOLE_LIMIT)
				: cleaned
		const trimmed = [...entry.lines, clipped].reduceRight<{
			readonly lines: readonly string[]
			readonly length: number
			readonly full: boolean
		}>(
			(accumulator, line) => {
				if (accumulator.full) return accumulator
				const nextLength = accumulator.length + line.length
				if (accumulator.lines.length > 0 && nextLength > PROGRESS_CONSOLE_LIMIT) {
					return { ...accumulator, full: true }
				}
				return { lines: [line, ...accumulator.lines], length: nextLength, full: false }
			},
			{ lines: [], length: 0, full: false },
		)
		this.#console.set(id, { lines: trimmed.lines, length: trimmed.length })
	}

	#armHeartbeat(): void {
		this.#stopHeartbeat()
		if (this.#heartbeat <= 0) return
		const timer = setInterval(() => {
			this.#pulse()
		}, this.#heartbeat)
		timer.unref()
		this.#timer = timer
	}

	#stopHeartbeat(): void {
		if (this.#timer === undefined) return
		clearInterval(this.#timer)
		this.#timer = undefined
	}

	#pulse(): void {
		if (this.#destroyed) return
		if (this.#mode === 'tty') {
			this.#renderTTY(true)
			return
		}
		const elapsed = Math.round(performance.now() - this.#origin)
		const slowestCase = this.#findSlowestCase()
		const slowestHook = this.#findSlowestHook()
		const heartbeat: ProgressHeartbeatEvent = {
			event: 'heartbeat',
			done: this.#done,
			planned: this.#planned,
			passed: this.#passed,
			failed: this.#failed,
			active: this.#active.size,
			...(slowestCase === undefined ? {} : { slowest: slowestCase.label }),
			time: elapsed,
			pid: this.#pid,
		}
		const step = slowestCase === undefined ? undefined : this.#lastStep.get(slowestCase.id)
		this.#writePermanent(
			`${renderProgressPulse(heartbeat, {
				...(slowestHook === undefined ? {} : { hook: slowestHook }),
				...(step === undefined ? {} : { step }),
			})}\n`,
		)
	}

	#findSlowestCase(): { readonly id: string; readonly label: string } | undefined {
		const entries = [...this.#active.entries()]
		if (entries.length === 0) return undefined
		const oldest = entries.reduce((best, current) =>
			current[1].startedAt < best[1].startedAt ? current : best,
		)
		return { id: oldest[0], label: `[${oldest[1].project}] ${oldest[1].name}` }
	}

	#findSlowestHook(): string | undefined {
		const entries = [...this.#hooks.values()]
		if (entries.length === 0) return undefined
		const oldest = entries.reduce((best, current) =>
			current.startedAt < best.startedAt ? current : best,
		)
		return oldest.label
	}

	#renderTTY(force: boolean): void {
		if (this.#mode !== 'tty' || this.#destroyed) return
		const now = performance.now()
		if (!force && this.#ttyRendered && now - this.#ttyLast < PROGRESS_TTY_INTERVAL_MS) return
		this.#ttyLast = now
		this.#ttyRendered = true
		const columns = this.#stream.columns ?? 80
		const barWidth = Math.max(10, Math.min(24, Math.floor(columns / 3)))
		const bar = renderBar({
			current: this.#done,
			total: Math.max(this.#planned, 1),
			width: barWidth,
			styler: this.#styler,
		})
		const suffix = this.#active.size > 0 ? ` | ${this.#active.size} active` : ''
		this.#stream.write(`\r${bar} (${this.#passed} passed, ${this.#failed} failed)${suffix}\x1b[K`)
		this.#ttyDirty = true
	}

	#clearTTY(): void {
		if (this.#mode !== 'tty' || !this.#ttyDirty) return
		this.#stream.write('\r\x1b[K')
		this.#ttyDirty = false
	}

	#writePermanent(chunk: string): void {
		this.#clearTTY()
		this.#stream.write(chunk)
	}
}
