import type {
	TLACase,
	TLAConfig,
	TLAEngineInterface,
	TLAFinding,
	TLAResult,
	TLASpec,
	TLATier,
} from '@src/core'
import type { CacheOptions } from '../types.js'
import type { TLAScanOptions } from './types.js'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
	attempt,
	canonicalStringify,
	isArray,
	isInteger,
	isNumber,
	isRecord,
	isString,
	pickDefined,
} from '@orkestrel/contract'
import { extractTLACitations, scanTLASource, TLA_DEFAULT_HEAP, TLA_DEFAULT_STORED } from '@src/core'
import { TLA_CACHE_OPTIONS } from '../constants.js'
import {
	computeCacheKey,
	readCache,
	requireContained,
	resolveCacheDirectory,
	resolveCacheLimit,
	writeCache,
} from '../helpers.js'

/**
 * Lists sorted TLA-ts specification stem names stored inside a directory.
 *
 * @param directory - The spec fixture directory path or file URL.
 * @returns Sorted spec names with `.tla.ts` stripped.
 * @throws When the directory cannot be listed.
 */
export function listTLASpecs(directory: string | URL): readonly string[] {
	const root = isString(directory) ? directory : fileURLToPath(directory)
	return readdirSync(root)
		.filter((name) => name.endsWith('.tla.ts'))
		.map((name) => name.slice(0, -'.tla.ts'.length))
		.toSorted((left, right) => left.localeCompare(right, 'en'))
}

/**
 * Reads one named `*.tla.ts` specification inside a directory, refusing path traversal.
 *
 * @param directory - The spec fixture directory path or file URL.
 * @param name - The single-segment spec stem name without `.tla.ts`.
 * @returns The raw UTF-8 specification source text.
 * @throws When `name` leaves `directory`, contains path separators, or cannot be read.
 */
export function readTLASpec(directory: string | URL, name: string): string {
	if (
		name === '' ||
		name === '.' ||
		name === '..' ||
		name.includes('/') ||
		name.includes('\\') ||
		name.includes(sep)
	) {
		throw new Error(`TLA spec name must be a single path segment: ${name}`)
	}
	const root = isString(directory) ? directory : fileURLToPath(directory)
	const target = requireContained(root, `${name}.tla.ts`)
	return readFileSync(target, 'utf8')
}

/**
 * Checks that every subject, contract citation, and header citation resolves inside `root`.
 *
 * @param root - The repository root directory path or file URL.
 * @param entry - The {@link TLACase} declaration whose subjects and contract are checked.
 * @param source - The raw TypeScript specification source text.
 * @returns Every `header` finding discovered, empty when all citations resolve cleanly.
 */
export function scanTLACitations(
	root: string | URL,
	entry: TLACase,
	source: string,
): readonly TLAFinding[] {
	const base = isString(root) ? root : fileURLToPath(root)
	const headerCitations = extractTLACitations(source)
	const allCitations: string[] = [
		...entry.subjects,
		...(entry.contract !== undefined ? [entry.contract] : []),
		...headerCitations.traces,
		...headerCitations.contracts,
	]
	const findings: TLAFinding[] = []
	for (const citation of allCitations) {
		const rangeMatch = /^(.*?):(\d+)(?:-(\d+))?$/u.exec(citation)
		const filePath = rangeMatch?.[1] ?? citation
		const startRaw = rangeMatch?.[2]
		const endRaw = rangeMatch?.[3]
		const contained = { path: '', escaped: false }
		try {
			contained.path = requireContained(base, filePath)
		} catch {
			contained.escaped = true
		}
		if (contained.escaped) {
			findings.push({
				name: entry.name,
				rule: 'header',
				detail: `Citation "${citation}" resolves outside root directory.`,
			})
			continue
		}
		if (!existsSync(contained.path) || !statSync(contained.path).isFile()) {
			findings.push({
				name: entry.name,
				rule: 'header',
				detail: `Citation "${citation}" does not point to an existing file.`,
			})
			continue
		}
		if (startRaw !== undefined) {
			const start = Number(startRaw)
			const end = endRaw === undefined ? start : Number(endRaw)
			const content = readFileSync(contained.path, 'utf8')
			const lines = content.split(/\r?\n/u)
			const total =
				content.length === 0
					? 0
					: content.endsWith('\n')
						? Math.max(0, lines.length - 1)
						: lines.length
			if (start < 1 || end < start || end > total) {
				findings.push({
					name: entry.name,
					rule: 'header',
					detail: `Citation "${citation}" line range is outside file length (${total}).`,
				})
			}
		}
	}
	return Object.freeze(findings)
}

/**
 * Scans, hermetically compiles, model-checks, and mutant-controls one TLA-ts spec.
 *
 * @param engine - The structural {@link TLAEngineInterface} implementation (for example `import * as tla from 'tla'`).
 * @param entry - The {@link TLACase} contract and state budget for the specification.
 * @param source - The raw TypeScript specification source text.
 * @param options - The cache settings, merged over `TLA_CACHE_OPTIONS`; `tools` and `variables`
 * extend the defaults.
 * @returns Search statistics, compiler tier, and every finding discovered.
 * @throws Thrown when the merged cache `limit` is not a positive integer or its `scope` is not one
 * path segment, before any scan runs and whether or not the cache is on.
 * @remarks A result with zero findings for a case with at least one planted control, every one of
 * which fired, is stored as a cache entry keyed by `source` and the canonical JSON of `entry`. The
 * entry carries its key, `name`, `tier`, and counts as stored data. A later call with byte-identical
 * inputs checks the embedded key and `name`, refuses a `tier` other than `native` or `canonical`,
 * requires empty `findings` and nonnegative integer counts with `distinct` within `entry.states`,
 * and returns the stored `tier` and counts, skipping the compile, the checks, and the mutant
 * controls. An entry that is not valid or not a regular file is a miss, and a zero-finding rescan
 * with a fired control overwrites it. A case with no controls is never stored, so it rescans each
 * call. The cache is advisory: an identity that cannot be read turns it off for the call, and a
 * failed write leaves the returned result unchanged. The key describes the `tla` copy resolved from
 * `root`, read from disk at call time: its files by path, size, modification time, installed
 * version, and listed integrity, never by content. `engine` is not part of the key, because a
 * caller-supplied engine carries no identity; pass `{ cache: { enabled: false } }` with a scripted
 * engine or any engine other than that copy. Reinstalling `tla`, or editing an installed dependency
 * in place without changing its version, is outside the key: start a new process after a reinstall,
 * because a reinstall inside a running process can store the old engine's result under the new key,
 * and pass `{ cache: { enabled: false } }` after an in-place edit.
 */
export async function scanTLA<TSpec extends TLASpec, TConfig extends TLAConfig>(
	engine: TLAEngineInterface<TSpec, TConfig>,
	entry: TLACase,
	source: string,
	options?: TLAScanOptions,
): Promise<TLAResult> {
	const cache: CacheOptions = {
		...TLA_CACHE_OPTIONS,
		...pickDefined(options?.cache),
		tools: [...new Set([...(TLA_CACHE_OPTIONS.tools ?? []), ...(options?.cache?.tools ?? [])])],
		variables: [
			...new Set([...(TLA_CACHE_OPTIONS.variables ?? []), ...(options?.cache?.variables ?? [])]),
		],
	}
	resolveCacheLimit(cache)
	resolveCacheDirectory(cache)

	const staticFindings = scanTLASource(entry.name, source)
	if (staticFindings.length > 0) {
		return Object.freeze({
			name: entry.name,
			generated: 0,
			distinct: 0,
			depth: 0,
			findings: staticFindings,
		})
	}

	const canonical = canonicalStringify(entry)
	const digest =
		canonical === undefined || entry.controls.length === 0
			? undefined
			: computeCacheKey(cache, [source, canonical])
	const stored = digest === undefined ? undefined : readCache(cache, digest)
	const parsed = stored === undefined ? undefined : attempt((): unknown => JSON.parse(stored))
	if (parsed?.success === true && isRecord(parsed.value)) {
		const hit = parsed.value
		const hitTier: unknown = Reflect.get(hit, 'tier')
		const hitGenerated: unknown = Reflect.get(hit, 'generated')
		const hitDistinct: unknown = Reflect.get(hit, 'distinct')
		const hitDepth: unknown = Reflect.get(hit, 'depth')
		const hitFindings: unknown = Reflect.get(hit, 'findings')
		if (
			Reflect.get(hit, 'key') === digest &&
			Reflect.get(hit, 'name') === entry.name &&
			(hitTier === 'native' || hitTier === 'canonical') &&
			isInteger(hitGenerated) &&
			hitGenerated >= 0 &&
			isInteger(hitDistinct) &&
			hitDistinct >= 0 &&
			hitDistinct <= entry.states &&
			isInteger(hitDepth) &&
			hitDepth >= 0 &&
			isArray(hitFindings) &&
			hitFindings.length === 0
		) {
			return Object.freeze({
				name: entry.name,
				tier: hitTier,
				generated: hitGenerated,
				distinct: hitDistinct,
				depth: hitDepth,
				findings: Object.freeze([]),
			})
		}
	}

	const findings: TLAFinding[] = []
	const covered = new Set(entry.controls.map((control) => control.target))
	for (const invariant of entry.invariants) {
		if (!covered.has(invariant)) {
			findings.push({
				name: entry.name,
				rule: 'uncontrolled',
				detail: `Invariant "${invariant}" has no matching TLAControl mutant.`,
			})
		}
	}
	if (entry.deadlock && !covered.has('deadlock')) {
		findings.push({
			name: entry.name,
			rule: 'uncontrolled',
			detail: 'Deadlock checking is enabled with no matching "deadlock" TLAControl mutant.',
		})
	}

	const compiled: { spec: TSpec | undefined; error: string | undefined } = {
		spec: undefined,
		error: undefined,
	}
	try {
		const raw = await engine.compile({
			source,
			fileName: `/${entry.name}.tla.ts`,
			files: new Map<string, string>(),
		})
		if (!isRecord(raw)) compiled.error = 'Engine compile() returned a non-record value.'
		else compiled.spec = raw
	} catch (error) {
		compiled.error = `Compile failed: ${error instanceof Error ? error.message : String(error)}`
	}
	if (compiled.spec === undefined) {
		findings.push({
			name: entry.name,
			rule: 'compile',
			detail: compiled.error ?? 'Compile failed.',
		})
		return Object.freeze({
			name: entry.name,
			generated: 0,
			distinct: 0,
			depth: 0,
			findings: Object.freeze(findings),
		})
	}

	const spec = compiled.spec
	const modules: unknown = Reflect.get(spec, 'preparedModules')
	const tierState: { value: TLATier } = { value: 'canonical' }
	if (isArray(modules)) {
		for (const item of modules) {
			if (!isRecord(item)) continue
			const itemName: unknown = Reflect.get(item, 'name')
			const inner: unknown = Reflect.get(item, 'module')
			if (
				itemName === 'ESNative' ||
				(isRecord(inner) && Reflect.get(inner, 'name') === 'ESNative')
			) {
				tierState.value = 'native'
				break
			}
		}
	}
	const tier = tierState.value

	const compileFindings: TLAFinding[] = []
	const notes: unknown = Reflect.get(spec, 'notes')
	if (isArray(notes) && notes.length > 0) {
		for (const note of notes) {
			compileFindings.push({
				name: entry.name,
				rule: 'note',
				detail: isString(note) ? note : String(note),
			})
		}
	}
	const exportCounts: unknown = Reflect.get(spec, 'exportCounts')
	if (!isRecord(exportCounts)) {
		compileFindings.push({
			name: entry.name,
			rule: 'skipped',
			detail: 'Compiled spec did not expose exportCounts metadata.',
		})
	} else {
		const functions: unknown = Reflect.get(exportCounts, 'functions')
		const called: unknown = Reflect.get(exportCounts, 'called')
		const calledOnLiterals: unknown = Reflect.get(exportCounts, 'calledOnLiterals')
		if (
			!isNumber(functions) ||
			!isNumber(called) ||
			!isNumber(calledOnLiterals) ||
			functions < 2 ||
			called !== functions ||
			calledOnLiterals > 0
		) {
			compileFindings.push({
				name: entry.name,
				rule: 'skipped',
				detail:
					`Export coverage incomplete: functions=${String(functions)}, ` +
					`called=${String(called)}, calledOnLiterals=${String(calledOnLiterals)}.`,
			})
		}
	}

	const rawConfig: unknown = Reflect.get(spec, 'config')
	const parsedConfig: TConfig | undefined = isString(rawConfig)
		? engine.parseConfig(rawConfig)
		: undefined
	if (parsedConfig === undefined || !isRecord(parsedConfig)) {
		compileFindings.push({
			name: entry.name,
			rule: 'compile',
			detail: 'Compiled spec config could not be parsed by engine.parseConfig().',
		})
	} else {
		const rawInvariants: unknown = Reflect.get(parsedConfig, 'invariants')
		if (!isArray(rawInvariants) || !rawInvariants.every((item) => isString(item))) {
			compileFindings.push({
				name: entry.name,
				rule: 'invariants',
				detail: 'Parsed config did not contain a string[] invariants list.',
			})
		} else {
			const actualInvariants = rawInvariants.filter((item) => isString(item))
			const expectedSet = new Set(entry.invariants)
			const actualSet = new Set(actualInvariants)
			const missing = entry.invariants.filter((item) => !actualSet.has(item))
			const unexpected = actualInvariants.filter((item) => !expectedSet.has(item))
			if (missing.length > 0 || unexpected.length > 0) {
				const parts: string[] = []
				if (missing.length > 0) parts.push(`missing [${missing.join(', ')}]`)
				if (unexpected.length > 0) parts.push(`unexpected [${unexpected.join(', ')}]`)
				compileFindings.push({
					name: entry.name,
					rule: 'invariants',
					detail: `Compiled invariants differ from TLACase declaration: ${parts.join('; ')}.`,
				})
			}
		}
	}

	findings.push(...compileFindings)
	if (compileFindings.length > 0 || parsedConfig === undefined) {
		return Object.freeze({
			name: entry.name,
			tier,
			generated: 0,
			distinct: 0,
			depth: 0,
			findings: Object.freeze(findings),
		})
	}

	const { config: _rawConfig, ...specRest } = spec
	const violations = new Map<string, TLAFinding>()
	const violatedInvariants = new Set<string>()
	const progressFindings: TLAFinding[] = []
	const baseRun: {
		result: Readonly<Record<string, unknown>> | undefined
		error: string | undefined
	} = {
		result: undefined,
		error: undefined,
	}
	try {
		const rawResult: unknown = await engine.check({
			...specRest,
			config: { ...parsedConfig, checkDeadlock: entry.deadlock },
			workers: 1,
			isContinued: true,
			isFingerprintDistanceSkipped: true,
			maxStoredValues: entry.stored ?? TLA_DEFAULT_STORED,
			maxHeapObjects: entry.heap ?? TLA_DEFAULT_HEAP,
			onProgress: (event: unknown): void => {
				if (!isRecord(event)) return
				const kind: unknown = Reflect.get(event, 'kind')
				if (kind === 'violation') {
					const statusRaw: unknown = Reflect.get(event, 'status')
					const statusText = isString(statusRaw) ? statusRaw : 'invariant-violation'
					const rawViolation: unknown = Reflect.get(event, 'violation')
					if (!isRecord(rawViolation)) return
					const vNameRaw: unknown = Reflect.get(rawViolation, 'name')
					const vName = isString(vNameRaw) ? vNameRaw : entry.name
					const rule =
						statusText === 'deadlock'
							? 'deadlock'
							: statusText === 'error'
								? 'failure'
								: 'violation'
					const rawTrace: unknown = Reflect.get(rawViolation, 'trace')
					const trace: string[] = []
					if (isArray(rawTrace)) {
						for (const step of rawTrace) {
							if (!isRecord(step)) continue
							const label: unknown = Reflect.get(step, 'label')
							const action: unknown = Reflect.get(step, 'action')
							const header =
								isString(label) && label.length > 0
									? label
									: isString(action) && action.length > 0
										? action
										: 'State'
							const stepState: unknown = Reflect.get(step, 'state')
							if (isRecord(stepState)) {
								const fields = Object.entries(stepState)
									.map(([key, value]) => `${key}=${engine.formatValue(value)}`)
									.join(', ')
								trace.push(`${header}: ${fields}`)
							} else {
								trace.push(header)
							}
						}
					}
					const key = `${rule}:${vName}`
					const existing = violations.get(key)
					if (
						existing === undefined ||
						(existing.trace === undefined && trace.length > 0) ||
						(existing.trace !== undefined &&
							trace.length > 0 &&
							trace.length < existing.trace.length)
					) {
						violations.set(key, {
							name: vName,
							rule,
							detail:
								rule === 'deadlock'
									? 'Deadlock reached.'
									: `Invariant or property "${vName}" violated.`,
							...(trace.length > 0 ? { trace } : {}),
						})
					}
					if (rule === 'violation') violatedInvariants.add(vName)
				} else if (kind === 'initial-state-violation') {
					const vNameRaw: unknown = Reflect.get(event, 'name')
					const vName = isString(vNameRaw) ? vNameRaw : entry.name
					const state: unknown = Reflect.get(event, 'state')
					const trace = isRecord(state)
						? [
								`Initial state: ${Object.entries(state)
									.map(([key, value]) => `${key}=${engine.formatValue(value)}`)
									.join(', ')}`,
							]
						: []
					const key = `violation:${vName}`
					const existing = violations.get(key)
					if (
						existing === undefined ||
						(existing.trace === undefined && trace.length > 0) ||
						(existing.trace !== undefined &&
							trace.length > 0 &&
							trace.length < existing.trace.length)
					) {
						violations.set(key, {
							name: vName,
							rule: 'violation',
							detail: `Initial state violated invariant "${vName}".`,
							...(trace.length > 0 ? { trace } : {}),
						})
					}
					violatedInvariants.add(vName)
				} else if (kind === 'warning') {
					const text: unknown = Reflect.get(event, 'text')
					progressFindings.push({
						name: entry.name,
						rule: 'warning',
						detail: isString(text) ? text : 'TLC evaluation warning.',
					})
				} else if (kind === 'failure') {
					const failure: unknown = Reflect.get(event, 'failure')
					const message: unknown = isRecord(failure) ? Reflect.get(failure, 'message') : undefined
					const toolMessage: unknown = isRecord(failure)
						? Reflect.get(failure, 'toolMessage')
						: undefined
					progressFindings.push({
						name: entry.name,
						rule: 'failure',
						detail: isString(message)
							? message
							: isString(toolMessage)
								? toolMessage
								: 'TLC evaluation failure.',
					})
				}
			},
			onPrint: (text: string): void => {
				if (/throws \(not a violation\)/u.test(text)) {
					progressFindings.push({ name: entry.name, rule: 'failure', detail: text.trim() })
				}
			},
		})
		if (!isRecord(rawResult)) baseRun.error = 'Engine check() returned a non-record value.'
		else baseRun.result = rawResult
	} catch (error) {
		baseRun.error = error instanceof Error ? error.message : String(error)
	}

	findings.push(...progressFindings)
	if (baseRun.result === undefined) {
		findings.push({
			name: entry.name,
			rule: 'failure',
			detail: `Base model check threw: ${baseRun.error ?? 'missing result'}`,
		})
		return Object.freeze({
			name: entry.name,
			tier,
			generated: 0,
			distinct: 0,
			depth: 0,
			findings: Object.freeze(findings),
		})
	}

	const genRaw: unknown = Reflect.get(baseRun.result, 'generatedStates')
	const distRaw: unknown = Reflect.get(baseRun.result, 'distinctStates')
	const queuedRaw: unknown = Reflect.get(baseRun.result, 'queuedStates')
	const depthRaw: unknown = Reflect.get(baseRun.result, 'depth')
	const statusRaw: unknown = Reflect.get(baseRun.result, 'status')
	const generated = isNumber(genRaw) ? genRaw : 0
	const distinct = isNumber(distRaw) ? distRaw : 0
	const queued = isNumber(queuedRaw) ? queuedRaw : 0
	const depth = isNumber(depthRaw) ? depthRaw : 0
	const status = isString(statusRaw) ? statusRaw : 'error'

	for (const [isAdditional, field] of [
		[false, 'violation'],
		[true, 'additionalViolation'],
	] as const) {
		const rawViolation: unknown = Reflect.get(baseRun.result, field)
		if (!isRecord(rawViolation)) continue
		const rule = isAdditional
			? 'violation'
			: status === 'deadlock'
				? 'deadlock'
				: status === 'error'
					? 'failure'
					: 'violation'
		const vNameRaw: unknown = Reflect.get(rawViolation, 'name')
		const vName = isString(vNameRaw) ? vNameRaw : entry.name
		const rawTrace: unknown = Reflect.get(rawViolation, 'trace')
		const trace: string[] = []
		if (isArray(rawTrace)) {
			for (const step of rawTrace) {
				if (!isRecord(step)) continue
				const label: unknown = Reflect.get(step, 'label')
				const action: unknown = Reflect.get(step, 'action')
				const header =
					isString(label) && label.length > 0
						? label
						: isString(action) && action.length > 0
							? action
							: 'State'
				const stepState: unknown = Reflect.get(step, 'state')
				if (isRecord(stepState)) {
					const fields = Object.entries(stepState)
						.map(([key, value]) => `${key}=${engine.formatValue(value)}`)
						.join(', ')
					trace.push(`${header}: ${fields}`)
				} else {
					trace.push(header)
				}
			}
		}
		const key = `${rule}:${vName}`
		const existing = violations.get(key)
		if (
			existing === undefined ||
			(existing.trace === undefined && trace.length > 0) ||
			(existing.trace !== undefined && trace.length > 0 && trace.length < existing.trace.length)
		) {
			violations.set(key, {
				name: vName,
				rule,
				detail:
					rule === 'deadlock'
						? 'Deadlock reached.'
						: isAdditional
							? `Additional invariant or property "${vName}" violated.`
							: `Invariant or property "${vName}" violated.`,
				...(trace.length > 0 ? { trace } : {}),
			})
		}
		if (rule === 'violation') violatedInvariants.add(vName)
	}

	const resultFailure: unknown = Reflect.get(baseRun.result, 'failure')
	if (isRecord(resultFailure)) {
		const message: unknown = Reflect.get(resultFailure, 'message')
		const toolMessage: unknown = Reflect.get(resultFailure, 'toolMessage')
		const detail = isString(message)
			? message
			: isString(toolMessage)
				? toolMessage
				: 'TLC evaluation failure.'
		if (!findings.some((finding) => finding.rule === 'failure' && finding.detail === detail)) {
			findings.push({ name: entry.name, rule: 'failure', detail })
		}
	}

	if (violatedInvariants.size > 0 && entry.invariants.length > 1) {
		for (const invariant of entry.invariants) {
			if (violatedInvariants.has(invariant)) continue
			const isoViolations = new Map<string, TLAFinding>()
			try {
				const isoResult: unknown = await engine.check({
					...specRest,
					config: { ...parsedConfig, invariants: [invariant], checkDeadlock: false },
					workers: 1,
					isContinued: false,
					isFingerprintDistanceSkipped: true,
					maxStoredValues: entry.stored ?? TLA_DEFAULT_STORED,
					maxHeapObjects: entry.heap ?? TLA_DEFAULT_HEAP,
					onProgress: (event: unknown): void => {
						if (!isRecord(event)) return
						const kind: unknown = Reflect.get(event, 'kind')
						if (kind === 'initial-state-violation') {
							const vNameRaw: unknown = Reflect.get(event, 'name')
							const vName = isString(vNameRaw) ? vNameRaw : invariant
							const state: unknown = Reflect.get(event, 'state')
							const trace = isRecord(state)
								? [
										`Initial state: ${Object.entries(state)
											.map(([key, value]) => `${key}=${engine.formatValue(value)}`)
											.join(', ')}`,
									]
								: []
							isoViolations.set(`violation:${vName}`, {
								name: vName,
								rule: 'violation',
								detail: `Initial state violated invariant "${vName}".`,
								...(trace.length > 0 ? { trace } : {}),
							})
						}
					},
					onPrint: (): void => undefined,
				})
				if (isRecord(isoResult)) {
					const isoViolation: unknown = Reflect.get(isoResult, 'violation')
					if (isRecord(isoViolation)) {
						const vNameRaw: unknown = Reflect.get(isoViolation, 'name')
						const vName = isString(vNameRaw) ? vNameRaw : invariant
						const rawTrace: unknown = Reflect.get(isoViolation, 'trace')
						const trace: string[] = []
						if (isArray(rawTrace)) {
							for (const step of rawTrace) {
								if (!isRecord(step)) continue
								const label: unknown = Reflect.get(step, 'label')
								const action: unknown = Reflect.get(step, 'action')
								const header =
									isString(label) && label.length > 0
										? label
										: isString(action) && action.length > 0
											? action
											: 'State'
								const stepState: unknown = Reflect.get(step, 'state')
								if (isRecord(stepState)) {
									const fields = Object.entries(stepState)
										.map(([key, value]) => `${key}=${engine.formatValue(value)}`)
										.join(', ')
									trace.push(`${header}: ${fields}`)
								} else {
									trace.push(header)
								}
							}
						}
						isoViolations.set(`violation:${vName}`, {
							name: vName,
							rule: 'violation',
							detail: `Invariant or property "${vName}" violated.`,
							...(trace.length > 0 ? { trace } : {}),
						})
					} else if (
						Reflect.get(isoResult, 'status') === 'invariant-violation' &&
						isoViolations.size === 0
					) {
						isoViolations.set(`violation:${invariant}`, {
							name: invariant,
							rule: 'violation',
							detail: `Invariant or property "${invariant}" violated.`,
						})
					}
				}
			} catch (error) {
				findings.push({
					name: entry.name,
					rule: 'failure',
					detail: `Isolated re-check for "${invariant}" threw: ${error instanceof Error ? error.message : String(error)}`,
				})
			}
			for (const [key, finding] of isoViolations.entries()) {
				const existing = violations.get(key)
				if (
					existing === undefined ||
					(existing.trace === undefined && (finding.trace?.length ?? 0) > 0) ||
					(existing.trace !== undefined &&
						finding.trace !== undefined &&
						finding.trace.length > 0 &&
						finding.trace.length < existing.trace.length)
				) {
					violations.set(key, finding)
				}
			}
		}
	}

	findings.push(...violations.values())
	if (status !== 'success') {
		const expectedRule =
			status === 'deadlock' ? 'deadlock' : status === 'error' ? 'failure' : 'violation'
		if (!findings.some((finding) => finding.rule === expectedRule)) {
			findings.push({
				name: entry.name,
				rule: expectedRule,
				detail: `Model check ended with status "${status}".`,
			})
		}
	} else if (queued > 0) {
		findings.push({
			name: entry.name,
			rule: 'incomplete',
			detail: `Model check stopped with ${queued} queued states remaining.`,
		})
	}
	if (distinct > entry.states) {
		findings.push({
			name: entry.name,
			rule: 'budget',
			detail: `Distinct state count (${distinct}) exceeded budget (${entry.states}).`,
		})
	}

	if (!findings.some((finding) => finding.rule !== 'uncontrolled')) {
		for (const control of entry.controls) {
			const counter = { index: 0, count: 0 }
			if (control.from.length > 0) {
				while (counter.index <= source.length - control.from.length) {
					const found = source.indexOf(control.from, counter.index)
					if (found < 0) break
					counter.count += 1
					counter.index = found + control.from.length
				}
			}
			if (counter.count !== 1) {
				findings.push({
					name: entry.name,
					rule: 'control',
					detail: `Control "${control.target}" pattern must occur exactly once in source; found ${counter.count}.`,
				})
				continue
			}

			const mutantSource = source.replace(control.from, () => control.to)
			const mutantCompiled: {
				spec: TSpec | undefined
				error: string | undefined
			} = { spec: undefined, error: undefined }
			try {
				const raw = await engine.compile({
					source: mutantSource,
					fileName: `/${entry.name}.tla.ts`,
					files: new Map<string, string>(),
				})
				if (!isRecord(raw)) mutantCompiled.error = 'Engine compile() returned a non-record value.'
				else mutantCompiled.spec = raw
			} catch (error) {
				mutantCompiled.error = error instanceof Error ? error.message : String(error)
			}
			if (mutantCompiled.spec === undefined) {
				findings.push({
					name: entry.name,
					rule: 'control',
					detail: `Control "${control.target}" mutant failed to compile: ${mutantCompiled.error ?? 'unknown error'}`,
				})
				continue
			}

			const mRawCfg: unknown = Reflect.get(mutantCompiled.spec, 'config')
			const mCfg: TConfig | undefined = isString(mRawCfg) ? engine.parseConfig(mRawCfg) : undefined
			if (mCfg === undefined || !isRecord(mCfg)) {
				findings.push({
					name: entry.name,
					rule: 'control',
					detail: `Control "${control.target}" mutant config could not be parsed.`,
				})
				continue
			}
			const isDeadlock = control.target === 'deadlock'
			if (!isDeadlock) {
				const mInvsRaw: unknown = Reflect.get(mCfg, 'invariants')
				const mInvs = isArray(mInvsRaw) ? mInvsRaw.filter((item) => isString(item)) : []
				if (!mInvs.includes(control.target)) {
					findings.push({
						name: entry.name,
						rule: 'control',
						detail: `Control "${control.target}" is absent from mutant invariants.`,
					})
					continue
				}
			}

			const { config: _mRawConfig, ...mSpecRest } = mutantCompiled.spec
			const mViolated = new Set<string>()
			const mRun: {
				result: Readonly<Record<string, unknown>> | undefined
				error: string | undefined
			} = { result: undefined, error: undefined }
			try {
				const rawResult: unknown = await engine.check({
					...mSpecRest,
					config: {
						...mCfg,
						invariants: isDeadlock ? [] : [control.target],
						checkDeadlock: isDeadlock,
					},
					workers: 1,
					isContinued: false,
					isFingerprintDistanceSkipped: true,
					maxStoredValues: entry.stored ?? TLA_DEFAULT_STORED,
					maxHeapObjects: entry.heap ?? TLA_DEFAULT_HEAP,
					onProgress: (event: unknown): void => {
						if (!isRecord(event)) return
						if (Reflect.get(event, 'kind') === 'initial-state-violation') {
							const vNameRaw: unknown = Reflect.get(event, 'name')
							if (isString(vNameRaw)) mViolated.add(vNameRaw)
						}
					},
					onPrint: (): void => undefined,
				})
				if (!isRecord(rawResult)) mRun.error = 'Engine check() returned a non-record value.'
				else mRun.result = rawResult
			} catch (error) {
				mRun.error = error instanceof Error ? error.message : String(error)
			}
			if (mRun.result === undefined) {
				findings.push({
					name: entry.name,
					rule: 'control',
					detail: `Control "${control.target}" mutant check errored: ${mRun.error ?? 'missing result'}`,
				})
				continue
			}
			const mStatusRaw: unknown = Reflect.get(mRun.result, 'status')
			const mStatus = isString(mStatusRaw) ? mStatusRaw : 'error'
			if (isDeadlock) {
				if (mStatus !== 'deadlock') {
					findings.push({
						name: entry.name,
						rule: 'control',
						detail: `Control "deadlock" did not trigger deadlock; status was "${mStatus}".`,
					})
				}
				continue
			}
			const mViolation: unknown = Reflect.get(mRun.result, 'violation')
			const mViolationName: unknown = isRecord(mViolation)
				? Reflect.get(mViolation, 'name')
				: undefined
			if (
				mStatus !== 'invariant-violation' ||
				(mViolationName !== control.target && !mViolated.has(control.target))
			) {
				findings.push({
					name: entry.name,
					rule: 'control',
					detail:
						`Control "${control.target}" did not violate its target invariant; ` +
						`status="${mStatus}", violation="${String(mViolationName)}".`,
				})
			}
		}
	}

	const result: TLAResult = Object.freeze({
		name: entry.name,
		tier,
		generated,
		distinct,
		depth,
		findings: Object.freeze(findings),
	})
	if (digest !== undefined && findings.length === 0) {
		attempt(() => writeCache(cache, digest, JSON.stringify({ key: digest, ...result })))
	}
	return result
}
