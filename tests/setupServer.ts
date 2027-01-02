import type { PlaywrightProviderOptions } from '@vitest/browser-playwright'
import type { ChildProcess, SpawnSyncReturns } from 'node:child_process'
import type { Server } from 'node:net'
import type { Browser, FrameLocator, Page } from 'playwright'
import type { TestContext } from 'vitest'
import type { Reporter, Vitest } from 'vitest/node'
import type { MatrixCase, MatrixReasonEngine, MatrixSubject, TLACase } from '@src/core'
import type {
	ChildHandle,
	ProgressConsoleFilter,
	ProgressEvent,
	ProgressFailure,
	ProgressRelation,
	ProgressRun,
	ProgressStreamInterface,
	ScratchInterface,
} from '@src/server'
import type { DistributionResolution, Format } from './setup.js'
import { createLogicalReasoner, createReason } from '@orkestrel/reason'
import { attempt, isArray, isObject, isString } from '@orkestrel/contract'
import { spawnSync } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import {
	DECLARATION_CONDITIONS,
	DECLARATION_EXTENSIONS,
	MODULE_EXTENSIONS,
	PING,
	RESOLUTIONS,
	RUNTIME_CONDITIONS,
} from './setup.js'
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { resolveBrowser, resolvePinnedBrowser } from '../configs/browsers.js'
import {
	buildMatrixRow,
	buildMatrixSubjects,
	invokeUnchecked,
	readProperty,
	requireValue,
} from '@src/core'
import {
	computeProgressRun,
	createScratch,
	PROGRESS_RELATIONS,
	ProgressReporter,
	renderProgress,
	supportsBytes,
	supportsCase,
	supportsDirectoryLinks,
	supportsFileLinks,
	supportsMode,
} from '@src/server'

/** Reads the installed Playwright page's native event-emitter listener count for chooser cleanup proofs. */
export function readChooserListeners(page: Page, event: 'filechooser' | 'close'): number {
	const count = invokeUnchecked<unknown>(page, readProperty(page, 'listenerCount'), [event])
	if (typeof count !== 'number') throw new Error('Provider listener count is not a number')
	return count
}

/** Launches the pinned real browser a chooser fixture runs in. */
export async function launchChooserBrowser(): Promise<Browser> {
	const options = resolveBrowser(resolvePinnedBrowser(), process.platform, process.env)
	return options.connectOptions === undefined
		? await chromium.launch({ headless: true, ...options.launchOptions })
		: await chromium.connect(options.connectOptions)
}

/**
 * Creates a real browser page with the tester-frame boundary a chooser command receives. Pass a
 * shared browser to reuse it; the caller then owns closing it and the fixture page.
 */
export async function createChooserFixture(shared?: Browser): Promise<{
	readonly browser: Browser
	readonly page: Page
	readonly iframe: FrameLocator
	readonly selector: string
	readonly duplicate: string
}> {
	const browser = shared ?? (await launchChooserBrowser())
	try {
		const page = await browser.newPage()
		await page.setContent('<iframe title="Chooser fixture"></iframe>')
		const frame = page.frames()[1]
		if (frame === undefined) throw new Error('Missing chooser fixture frame')
		await frame.setContent(
			'<label>Attachments<input type="file" multiple></label><label>Other<input type="file"></label>',
		)
		return {
			browser,
			page,
			iframe: page.frameLocator('iframe'),
			selector: 'input[type=file] >> nth=0',
			duplicate: 'input[type=file]',
		}
	} catch (error) {
		if (shared === undefined) await browser.close()
		throw error
	}
}

// The package ships one probe per host capability, and each is proved against real fixtures in
// tests/src/server/helpers.test.ts. Reading them here makes the suites consumers of the shipped
// mechanism rather than of a second one that can answer differently. Setup calls each probe a
// single time, so a suite gating on a capability pays for one allocation rather than one per case.

/** Reports whether this host links a file, as {@link supportsFileLinks} reads it. */
export const FILE_LINKS = supportsFileLinks()

/** Reports whether this host links a directory, as {@link supportsDirectoryLinks} reads it. */
export const DIRECTORY_LINKS = supportsDirectoryLinks()

/** Reports whether this host stores POSIX permission bits, as {@link supportsMode} reads it. */
export const POSIX_MODE = supportsMode()

/** Reports whether this host distinguishes filenames by case, as {@link supportsCase} reads it. */
export const CASE_SENSITIVE_FS = supportsCase()

/**
 * Reports whether this host accepts a filename carrying a raw byte no UTF-8 decoder resolves, as
 * {@link supportsBytes} reads it.
 */
export const RAW_BYTE_NAMES = supportsBytes()

/**
 * Lists every host-capability probe, paired with the name its failures are reported under. The
 * pairs are a case matrix rather than test registration, so a residue or boolean proof runs once
 * per probe instead of being written out per probe.
 */
export const HOST_PROBES: ReadonlyArray<readonly [name: string, probe: () => boolean]> =
	Object.freeze([
		Object.freeze<readonly [name: string, probe: () => boolean]>([
			'supportsDirectoryLinks',
			supportsDirectoryLinks,
		]),
		Object.freeze<readonly [name: string, probe: () => boolean]>([
			'supportsFileLinks',
			supportsFileLinks,
		]),
		Object.freeze<readonly [name: string, probe: () => boolean]>(['supportsMode', supportsMode]),
		Object.freeze<readonly [name: string, probe: () => boolean]>(['supportsCase', supportsCase]),
		Object.freeze<readonly [name: string, probe: () => boolean]>(['supportsBytes', supportsBytes]),
	])

/**
 * Lists every environment variable a host's `os.tmpdir()` reads. Each platform reads its own name
 * first — win32 takes `TEMP`, then `TMP`; POSIX takes `TMPDIR`, then `TMP`, then `TEMP` — so an
 * override that sets one name steers one platform, and an override that sets the whole set steers
 * either.
 */
export const TEMPORARY_VARIABLES: readonly string[] = Object.freeze(['TMPDIR', 'TEMP', 'TMP'])

/**
 * Lists absolute target spellings that carry a root of their own. `relative` compares spellings and
 * reads no filesystem, so neither the drive nor the share has to exist for the comparison to
 * answer.
 */
export const FOREIGN_ROOT_PATHS: readonly string[] = Object.freeze([
	'Z:\\orkestrel-test-outside',
	'\\\\orkestrel-test-host\\share\\outside',
])

/**
 * Attempts the permission hold `destroyScratch`'s POSIX case is built on, and report whether the host
 * really refused the removal.
 *
 * @returns True if removing a directory entry under a parent stripped of write permission was
 * refused; false if the host removed it anyway.
 */
export function probePermissionHold(): boolean {
	const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-hold-probe-'))
	const held = join(parent, 'held')
	mkdirSync(held)
	chmodSync(parent, 0o500)
	try {
		rmSync(held, { force: true, recursive: true })
		return false
	} catch {
		return true
	} finally {
		chmodSync(parent, 0o700)
		rmSync(parent, { force: true, recursive: true })
	}
}

/**
 * Counts the socket handles holding this process's event loop open.
 *
 * @returns The number of live TCP socket resources, server listeners excluded.
 */
export function countSocketHandles(): number {
	return process.getActiveResourcesInfo().filter((name) => name === 'TCPSocketWrap').length
}

/**
 * Points every temporary-directory environment variable at one directory.
 *
 * @param path - The directory `os.tmpdir()` reports while the override holds.
 * @returns A function restoring each variable to the value it held before the call.
 */
export function overrideTemporaryDirectory(path: string): () => void {
	const saved = new Map<string, string | undefined>()
	for (const name of TEMPORARY_VARIABLES) {
		saved.set(name, process.env[name])
		process.env[name] = path
	}
	// Assigning `undefined` writes the string `'undefined'`, so a variable that was unset before the
	// override is restored by deleting it rather than by assigning its saved value back.
	return () => {
		for (const [name, value] of saved) {
			if (value === undefined) delete process.env[name]
			else process.env[name] = value
		}
	}
}

/**
 * Holds a Node program that keeps a worker thread running, prints `ready`, and exits from its main
 * thread when its standard input ends.
 */
export const THREAD_EXIT_SOURCE = `const { Worker } = require('node:worker_threads')
new Worker('for (;;) {}', { eval: true }).once('online', () => {
	process.stdin.once('end', () => process.exit(0))
	process.stdin.resume()
	process.stdout.write('ready\\n')
})`

/**
 * Holds a Node program that starts a child which exits immediately, prints the child's pid, and then
 * blocks its own thread, so its event loop never reaps the child.
 */
export const ZOMBIE_SOURCE = `const { spawn } = require('node:child_process')
const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
child.once('spawn', () => {
	process.stdout.write(String(child.pid) + '\\n')
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
})`

/**
 * Scans the state letter of every thread of one process from the Linux process table.
 *
 * @param pid - The process id.
 * @returns Each thread id whose `stat` reads mapped to its state letter, or `undefined` when the
 * process's `task` directory cannot be listed.
 */
export function scanThreadStates(pid: number): Readonly<Record<string, string>> | undefined {
	const directory = join('/proc', String(pid), 'task')
	const listing = attempt(() => readdirSync(directory))
	if (!listing.success) return undefined
	return Object.freeze(
		Object.fromEntries(
			listing.value.flatMap((thread) => {
				const text = attempt(() => readFileSync(join(directory, thread, 'stat'), 'utf8'))
				const state = text.success ? /\) (\S) [^)]*$/u.exec(text.value)?.[1] : undefined
				return state === undefined ? [] : [[thread, state]]
			}),
		),
	)
}

/**
 * Checks whether a thread scan shows a process's leader exited while another of its threads runs.
 *
 * @param pid - The process id, which is also its leader thread's id.
 * @param states - A {@link scanThreadStates} reading of that process.
 * @returns True if the leader reads `Z` and another thread reads a state other than `Z` or `X`;
 * false otherwise.
 */
export function matchesExitWindow(
	pid: number,
	states: Readonly<Record<string, string>> | undefined,
): boolean {
	return (
		states?.[String(pid)] === 'Z' &&
		Object.values(states).some((state) => state !== 'Z' && state !== 'X')
	)
}

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// The built output directory convention a browser face may publish from. Every
// selection reads this prefix off the export target and never off the subpath name. A
// workspace whose only published face is the browser one publishes that face at the
// root subpath, so a rule keyed on the subpath name drives a browser bundle through
// Node and the miss is silent.
export const BROWSER_OUTPUT = './dist/src/browser/'
export const ABSENT_SUBPATH = '/no-subpath-is-published-under-this-name'
// A compiler diagnostic that says where it is: the path relative to the directory
// the compiler ran in, the 1-based line and column, the code, and the message. The
// diagnostics are the verdict rather than the exit code, which differs between the
// compiler majors this toolchain supports, so a reported line matching nothing here
// came from something other than a check of a consumer module.
export const DIAGNOSTIC_PATTERN = /^(.+?)\(\d+,\d+\): error TS\d+: /u
export const ESM_DRIVER = 'drive.mjs'
export const CJS_DRIVER = 'drive.cjs'
export const CONSUMER_MANIFEST = `{ "name": "distribution-consumer", "private": true, "type": "module" }\n`
export const ESM_DRIVER_SOURCE = `const entry = await import(process.argv[2])
process.stdout.write(JSON.stringify(Object.keys(entry).sort()))
`
export const CJS_DRIVER_SOURCE = `const entry = require(process.argv[2])
process.stdout.write(JSON.stringify(Object.keys(entry).sort()))
`

// The extensions a JavaScript handler loads as modules. Node loads a native addon
// through its addon handler instead, so that extension is named separately.
export const ADDON_EXTENSION = '.node'

export interface TargetResolution {
	readonly target: string
}

// The driver a bundled consumer reads declarations under. A browser application
// compiles through a bundler, so the browser drive answers under this one alone,
// and naming it here is what keeps that selection tied to the driver it selects.
export const BROWSER_DRIVER = requireValue(
	RESOLUTIONS.find((candidate) => candidate.label === 'bundler'),
	"RESOLUTIONS carries no 'bundler' row",
)

// One published subpath, resolved to what this proof can drive: the specifier a
// consumer writes, whether the declarations its consumer formats resolve at all,
// whether its target is a browser bundle, and whether it answers `import` and
// `require` at all.
export interface Entry {
	readonly subpath: string
	readonly specifier: string
	readonly mapping: unknown
	readonly declaration: {
		readonly module: boolean
		readonly commonjs: boolean
		readonly browser: boolean
	}
	readonly browser: boolean
	readonly module: boolean
	readonly commonjs: boolean
	readonly required: boolean
}

// The installed tree every claim is read from. Every subpath the exports map names
// lands in exactly one of `entries`, `undeclared`, and `excluded`, so a subpath this
// proof cannot drive is reported rather than dropped.
export interface InstalledConsumerFixture {
	readonly consumer: string
	readonly installed: string
	readonly archives: readonly string[]
	readonly entries: readonly Entry[]
	readonly subpaths: readonly string[]
	readonly undeclared: readonly string[]
	readonly excluded: readonly string[]
	readonly targets: readonly string[]
}

/** Holds what one spawned Vitest run over a fixture configuration returned and wrote. */
export interface VitestFixtureRun {
	/** Holds the spawned process result. */
	readonly result: SpawnSyncReturns<string>
	/** Holds the progress file text, or `undefined` when the run wrote none. */
	readonly progress: string | undefined
	/** Holds the JSON report text, or `undefined` when the run wrote none. */
	readonly report: string | undefined
	/**
	 * Counts the `ProgressReporter` instances the run's reporters held at `onInit`, or holds
	 * `undefined` when the fixture's recorder never initialized.
	 */
	readonly instances: number | undefined
}

/** Places the progress plugin, or a listed progress reporter, in one fixture configuration. */
export interface PluginFixtureOptions {
	/** If `true`, the root `plugins` mount the plugin; if `false`, they mount only the recorder. */
	readonly root: boolean
	/** If `true`, every project's `plugins` mount the same plugin value; if `false`, none does. */
	readonly projects: boolean
	/** If `true`, the root `test.reporters` list a `ProgressReporter`; if `false`, it lists none. */
	readonly listed: boolean
	/**
	 * If `true`, the root `test.outputFile` names the progress file and the JSON report; if `false`,
	 * the configuration names no output file.
	 */
	readonly named: boolean
	/**
	 * If `true`, the configuration imports the built entry by its file path, so each evaluation of
	 * the configuration loads its own copy of the module; if `false`, it imports the entry by its
	 * package name.
	 */
	readonly path: boolean
}

export function isNonArrayObject(value: unknown): value is Readonly<Record<string, unknown>> {
	return isObject(value) && !isArray(value)
}

export function isNames(value: unknown): value is readonly string[] {
	return isArray(value) && value.every((name) => isString(name))
}

// Whether a string is a valid package target. Node rejects a target outside the
// package and a target containing a dot, parent, or node_modules segment during
// package-target resolution. A later module-resolution failure is not the same
// thing: an array falls through the former and keeps the latter.
export function isPackageTarget(target: string): boolean {
	if (!target.startsWith('./')) return false
	for (const segment of target.slice(2).split(/[\\/]/u)) {
		const result = attempt(() => decodeURIComponent(segment))
		const decoded = result.success ? result.value : segment
		const normalized = decoded.toLowerCase()
		if (normalized === '.' || normalized === '..' || normalized === 'node_modules') return false
	}
	return true
}

export function readJson(path: string): unknown {
	const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
	return parsed
}

export function readManifestName(path: string): string {
	const manifest = readJson(path)
	if (!isNonArrayObject(manifest) || typeof manifest.name !== 'string') {
		throw new Error(`The manifest at ${path} declares no package name`)
	}
	return manifest.name
}

export function writeFile(path: string, content: string): void {
	mkdirSync(dirname(path), { recursive: true })
	writeFileSync(path, content)
}

export function readOutput(result: SpawnSyncReturns<string>): string {
	return `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
}

export function runNpm(
	args: readonly string[],
	cwd: string,
	cache: string,
): SpawnSyncReturns<string> {
	const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm'
	// Windows needs a shell to launch a `.cmd`: Node refuses one directly since the
	// batch-argument hardening, and `spawnSync` returns `EINVAL` with a null status
	// rather than an exit code a caller can read. Every following argument is a literal or
	// a path this file built, so the shell has nothing to escape.
	const SHELL = process.platform === 'win32'
	return spawnSync(NPM, [...args], {
		cwd,
		encoding: 'utf8',
		env: { ...process.env, npm_config_cache: cache },
		shell: SHELL,
		windowsHide: true,
	})
}

export function runNode(args: readonly string[], cwd: string): SpawnSyncReturns<string> {
	return spawnSync(process.execPath, [...args], { cwd, encoding: 'utf8', windowsHide: true })
}

// Node's own condition matching, read in declaration order.
export function resolvePackageTarget(
	entry: unknown,
	conditions: readonly string[],
): TargetResolution | undefined {
	if (typeof entry === 'string') return { target: entry }
	if (isArray(entry)) {
		for (const member of entry) {
			const resolved = resolvePackageTarget(member, conditions)
			if (resolved !== undefined && isPackageTarget(resolved.target)) return resolved
		}
		return undefined
	}
	if (!isNonArrayObject(entry)) return undefined
	for (const [condition, nested] of Object.entries(entry)) {
		if (condition !== 'default' && !conditions.includes(condition)) continue
		const resolved = resolvePackageTarget(nested, conditions)
		if (resolved !== undefined) return resolved
	}
	return undefined
}

// A flat entry, a condition-nested entry, and a fallback list all resolve through
// one walker. An entry may declare `types` beside `default` at its top level
// rather than inside `import`, so a fixed `entry.import.types` lookup is not
// equivalent to condition resolution.
export function resolveTarget(entry: unknown, conditions: readonly string[]): string | undefined {
	return resolvePackageTarget(entry, conditions)?.target
}

// Whether a path is a physical file. TypeScript's file-existence check refuses a
// directory at the same spelling and continues to the outer package scope.
export function matchesFile(path: string): boolean {
	try {
		return statSync(path).isFile()
	} catch {
		return false
	}
}

// TypeScript resolves a declaration target by accepting an existing declaration
// directly or by substituting beside a JavaScript target. A missing target leaves
// the containing condition or fallback list unresolved, so the walk continues.
export function targetToDeclaration(target: string, installed: string): string | undefined {
	if (!isPackageTarget(target)) return undefined
	const declaration = target.endsWith('.cjs')
		? `${target.slice(0, -4)}.d.cts`
		: target.endsWith('.mjs')
			? `${target.slice(0, -4)}.d.mts`
			: target.endsWith('.js')
				? `${target.slice(0, -3)}.d.ts`
				: isDeclaration(target)
					? target
					: undefined
	if (declaration === undefined) return undefined
	return matchesFile(join(installed, declaration)) ? declaration : undefined
}

// The declaration TypeScript resolves through one importing format's conditions.
// Condition objects keep manifest order, and arrays keep fallback order.
export function resolveDeclaration(
	entry: unknown,
	conditions: readonly string[],
	installed: string,
): string | undefined {
	if (typeof entry === 'string') return targetToDeclaration(entry, installed)
	if (isArray(entry)) {
		for (const member of entry) {
			const resolved = resolveDeclaration(member, conditions, installed)
			if (resolved !== undefined) return resolved
		}
		return undefined
	}
	if (!isNonArrayObject(entry)) return undefined
	for (const [condition, nested] of Object.entries(entry)) {
		if (condition !== 'default' && !conditions.includes(condition)) continue
		const resolved = resolveDeclaration(nested, conditions, installed)
		if (resolved !== undefined) return resolved
	}
	return undefined
}

// The nearest package scope that decides a `.d.ts` declaration's module format. A
// physical nested manifest starts a scope even when it omits `type` or cannot be
// parsed. A directory at that spelling is not a manifest, so the walk continues.
export function readPackageType(installed: string, target: string): unknown {
	return readDirectoryType(installed, dirname(join(installed, target)))
}

export function readDirectoryType(installed: string, directory: string): unknown {
	const path = join(directory, 'package.json')
	if (matchesFile(path)) {
		try {
			const manifest = readJson(path)
			return isNonArrayObject(manifest) ? manifest.type : undefined
		} catch {
			return undefined
		}
	}
	if (directory === installed) return undefined
	const parent = dirname(directory)
	return parent === directory ? undefined : readDirectoryType(installed, parent)
}

export function resolvesBrowser(entry: unknown): boolean {
	const module = resolveTarget(entry, RUNTIME_CONDITIONS.browser)
	if (module !== undefined && module.startsWith(BROWSER_OUTPUT)) return true
	if (module === undefined) return false
	const imported = resolveTarget(entry, RUNTIME_CONDITIONS.module)
	const required = resolveTarget(entry, RUNTIME_CONDITIONS.commonjs)
	return module !== imported && module !== required
}

// Whether the target selected by Node's CommonJS conditions is a module require can
// load. A JavaScript target takes its own nearest package scope. Native addons and
// extensionless targets have their own CommonJS handlers.
export function resolvesCommonJS(entry: unknown, installed: string): boolean {
	const target = resolveTarget(entry, RUNTIME_CONDITIONS.commonjs)
	if (target === undefined) return false
	const name = target.slice(target.lastIndexOf('/') + 1)
	if (name.endsWith('.cjs')) return true
	if (name.endsWith('.mjs')) return false
	if (name.endsWith('.node')) return true
	if (!name.includes('.')) return true
	return name.endsWith('.js') && readPackageType(installed, target) !== 'module'
}

// Whether the declaration selected by a typed CommonJS consumer admits that entry.
// A `.d.cts` declaration admits and a `.d.mts` declaration refuses. A `.d.ts`
// declaration takes its own nearest package scope.
export function declaresCommonJS(entry: unknown, installed: string): boolean {
	const declaration = resolveDeclaration(entry, DECLARATION_CONDITIONS.commonjs, installed)
	if (declaration === undefined) return false
	if (declaration.endsWith('.d.cts')) return true
	if (declaration.endsWith('.d.mts')) return false
	return declaration.endsWith('.d.ts') && readPackageType(installed, declaration) !== 'module'
}

// Every target an entry names under any condition. A fallback list omits members
// Node rejects during package-target validation, because no reader can take them.
export function collectExportTargets(entry: unknown): readonly string[] {
	if (typeof entry === 'string') return [entry]
	if (isArray(entry)) return entry.flatMap(collectExportTargets).filter(isPackageTarget)
	if (!isNonArrayObject(entry)) return []
	return Object.values(entry).flatMap((nested) => collectExportTargets(nested))
}

// Whether a target is a file a runtime loads for its names, which is what a
// declaration is owed for. The extension on the target's own file name decides it,
// and a name carrying no extension is code: `require` reads such a file through its
// JavaScript handler, so an extensionless target loads and publishes names. Node
// loads `.node` through its native-addon handler. Every other extension is an asset
// a consumer reads rather than imports — a stylesheet, a WebAssembly binary, the
// `"./package.json"` manifest pointer, and a declaration alike.
// The cost is an extensionless file published for a reader, such as a `LICENSE`:
// that target reports undeclared until it is given an extension or a declaration.
export function isModule(target: string): boolean {
	const name = target.slice(target.lastIndexOf('/') + 1)
	const dot = name.lastIndexOf('.')
	if (name.endsWith(ADDON_EXTENSION)) return true
	return dot === -1 || MODULE_EXTENSIONS.includes(name.slice(dot))
}

// Whether a resolved target is a declaration rather than the JavaScript a
// `default` branch answers with when the entry declares no `types` condition.
export function isDeclaration(target: string): boolean {
	return DECLARATION_EXTENSIONS.some((extension) => target.endsWith(extension))
}

// The declarations the Node module, Node CommonJS, and browser drives compare
// against. Each field uses the conditions of the TypeScript consumer paired with
// that runtime. A JavaScript target resolves through TypeScript's adjacent
// declaration substitution rather than standing in for the declaration itself.
export function readDeclaration(
	entry: unknown,
	installed: string,
): {
	readonly module: string | undefined
	readonly commonjs: string | undefined
	readonly browser: string | undefined
} {
	return {
		module: resolveDeclaration(entry, DECLARATION_CONDITIONS.module, installed),
		commonjs: resolveDeclaration(entry, DECLARATION_CONDITIONS.commonjs, installed),
		browser: resolveDeclaration(entry, DECLARATION_CONDITIONS.browser, installed),
	}
}

// The entries one compile driver can resolve under its own conditions.
export function selectEntries(
	entries: readonly Entry[],
	conditions: readonly string[],
): readonly Entry[] {
	return entries.filter(
		(entry) =>
			resolveTarget(entry.mapping, conditions) !== undefined &&
			(!conditions.includes('require') || entry.commonjs),
	)
}

// The compile drivers whose conditions reach one entry under one importing format.
// A driver that resolves no target for that entry compiles nothing, so a consumer
// written under it would report a resolution failure this package never made.
export function selectDrivers(entry: Entry, format: Format): readonly DistributionResolution[] {
	return RESOLUTIONS.filter(
		(driver) => selectEntries([entry], driver.conditions[format]).length > 0,
	)
}

// Require-loadable entries that declare CommonJS support but a typed CommonJS
// consumer cannot compile against. A default branch resolving under the require
// condition set makes no CommonJS claim.
export function selectUntypable(entries: readonly Entry[], installed: string): readonly Entry[] {
	return entries.filter(
		(entry) =>
			entry.required &&
			isNonArrayObject(entry.mapping) &&
			Object.hasOwn(entry.mapping, 'require') &&
			!declaresCommonJS(entry.mapping, installed),
	)
}

// One surface comparison, written as the consumer module that proves it: the
// installed entry that consumer imports, the file extension fixing its importing
// format, the names a real runtime published off it, and the driver whose scratch
// project compiles it.
export interface ConsumerSurfaceFixture {
	readonly entry: Entry
	readonly extension: string
	readonly published: readonly string[]
	readonly driver: DistributionResolution
}

// A scratch project over named consumer modules, written beside them so their own
// resolution reaches the installed package. Nothing is emitted and no ambient types
// are pulled in, so what the check reads is the installed declarations alone.
export function writeProject(
	stage: InstalledConsumerFixture,
	name: string,
	driver: DistributionResolution,
	files: readonly string[],
): string {
	const path = join(stage.consumer, `tsconfig.${name}.json`)
	const project = {
		compilerOptions: {
			module: driver.module,
			moduleResolution: driver.resolution,
			noEmit: true,
			skipLibCheck: true,
			strict: true,
			target: 'esnext',
			types: [],
		},
		files: [...files],
	}
	writeFile(path, `${JSON.stringify(project, undefined, '\t')}\n`)
	return path
}

// The diagnostics the compiler this workspace installs reports for one scratch
// project. The compiler runs as a command, so nothing here reaches an API that
// moves between its majors, and the located lines it prints are the verdict rather
// than the exit code, which moves between them. A line carrying no location, a line
// naming the scratch project rather than a consumer module, and anything at all on
// the error stream are faults of this proof rather than of the package under proof,
// so each is raised where it happens instead of counted against the package.
export function checkProject(stage: InstalledConsumerFixture, project: string): readonly string[] {
	// The compiler this workspace installs, run as a command rather than called in
	// process: the command and its plain-text diagnostics are the same across the
	// compiler majors this toolchain supports, and its in-process API is not. It is
	// resolved from the workspace under proof, so a consumer of the packed artifact is
	// checked by the same compiler that workspace's own `check` script runs.
	const TSC = join(
		dirname(createRequire(join(ROOT, 'package.json')).resolve('typescript/package.json')),
		'bin/tsc',
	)
	const result = runNode([TSC, '--noEmit', '--pretty', 'false', '-p', project], stage.consumer)
	const refused = `${result.stderr ?? ''}`.trim()
	if (refused.length > 0) {
		throw new Error(`The consumer compiler wrote ${refused} to its error stream`)
	}
	const reported: string[] = []
	for (const line of `${result.stdout ?? ''}`.split(/\r\n|\n/u)) {
		if (line.trim().length === 0) continue
		const last = reported.at(-1)
		// An elaborated diagnostic prints its detail on indented lines under its own
		// first line, so each of those joins the diagnostic it elaborates.
		if (/^\s/u.test(line) && last !== undefined) {
			reported[reported.length - 1] = `${last} ${line.trim()}`
			continue
		}
		const located = DIAGNOSTIC_PATTERN.exec(line)?.[1]
		if (located === undefined) {
			throw new Error(`The consumer compiler reported ${line}, which names no location`)
		}
		if (resolve(stage.consumer, located) === project) {
			throw new Error(`The scratch project is itself at fault: ${line}`)
		}
		reported.push(line)
	}
	if (reported.length === 0 && result.status !== 0) {
		throw new Error(`The consumer compiler refused the project: ${readOutput(result)}`)
	}
	return reported
}

// One installed entry's published names checked against its own declarations by
// the compiler this workspace installs, in the direction each divergence surfaces
// under. The runtime's key list is written into the consumer as a literal, so the
// published side comes from a real process and the declared side from the
// declarations that process's package ships, and the two can disagree. A name the
// declarations carry and the runtime does not lands on `declared`. A name the
// runtime carries and the declarations do not, and a name the declarations publish
// as a type alone, land on `surfaced`: a variable widens into the type
// `declared` annotates, and only `surfaced` reads the literal's own keys back.
// Each names the member it is about, so the failure says which export moved.
export function checkSurface(
	stage: InstalledConsumerFixture,
	surface: ConsumerSurfaceFixture,
): readonly string[] {
	const slug = surface.entry.subpath.replaceAll(/[^\w]+/gu, '-')
	const name = `surface.${surface.driver.label}${slug}.${surface.extension}`
	const module = `${name}`
	const keys = surface.published.map((key) => `${JSON.stringify(key)}: true`).join(', ')
	writeFile(
		join(stage.consumer, module),
		`import * as entry from ${JSON.stringify(surface.entry.specifier)}
const published = {${keys.length === 0 ? '' : ` ${keys} `}} as const
const declared: Record<keyof typeof entry, true> = published
const surfaced: Record<keyof typeof published, true> = declared
`,
	)
	const project = writeProject(stage, name, surface.driver, [`./${module}`])
	return checkProject(stage, project).map((line) => `${surface.driver.label}: ${line}`)
}

// One consumer module importing every installed entry, written where its own
// resolution finds the installed package.
export function writeConsumerProbe(
	stage: InstalledConsumerFixture,
	path: string,
	specifiers: readonly string[],
): void {
	const names: string[] = []
	const bindings: string[] = []
	for (const [index, specifier] of specifiers.entries()) {
		const binding = `entry${String(index)}`
		names.push(binding)
		bindings.push(`import * as ${binding} from ${JSON.stringify(specifier)}`)
	}
	const source = `${bindings.join('\n')}\nexport const surface = [${names.join(', ')}]\n`
	writeFile(join(stage.consumer, path), source)
}

// The runtime key set a real process reads off one installed entry under one
// condition. The driver is a file rather than an `--eval` string, so the specifier
// travels as an argument and nothing needs escaping.
export function driveRuntime(
	stage: InstalledConsumerFixture,
	specifier: string,
	driver: string,
): readonly string[] {
	const result = runNode([join(stage.consumer, driver), specifier], stage.consumer)
	if (result.status !== 0) {
		throw new Error(`Loading ${specifier} from the consumer failed: ${readOutput(result)}`)
	}
	const published: unknown = JSON.parse(result.stdout)
	if (!isNames(published)) throw new Error(`The driver printed no name list for ${specifier}`)
	return published
}

export const BROWSER_PAGE = `<!doctype html>
<html lang="en">
	<head>
		<meta charset="UTF-8" />
		<title>Distribution</title>
	</head>
	<body>
		<script type="module" src="./main.js"></script>
	</body>
</html>
`

export function readContentType(path: string): string {
	if (path.endsWith('.html')) return 'text/html'
	if (path.endsWith('.js')) return 'text/javascript'
	if (path.endsWith('.css')) return 'text/css'
	if (path.endsWith('.json') || path.endsWith('.map')) return 'application/json'
	return 'application/octet-stream'
}

// `resolveBrowser` answers with provider options and never reports absence: its
// last resort is a channel nothing verified. So the launch is attempted and its
// rejection classified, rather than probed for and ruled on.
export function describeBrowser(options: PlaywrightProviderOptions): string {
	const endpoint = options.connectOptions?.wsEndpoint
	if (endpoint !== undefined) return `the browser server at ${endpoint}`
	const executable = options.launchOptions?.executablePath
	if (executable !== undefined) return `the executable at ${executable}`
	const channel = options.launchOptions?.channel
	if (channel !== undefined) return `the ${channel} channel`
	return 'the Chromium Playwright installed for itself'
}

export async function launchBrowser(options: PlaywrightProviderOptions): Promise<Browser> {
	const endpoint = options.connectOptions?.wsEndpoint
	if (endpoint !== undefined) return chromium.connect(endpoint)
	return chromium.launch({ ...options.launchOptions, headless: true })
}

// A consumer of one installed browser entry, bundled by the Vite toolchain this
// workspace already declares. Nothing is stubbed: the bundle resolves the installed
// package and its whole transitive graph as an application consuming it would.
export async function bundleEntry(stage: InstalledConsumerFixture, entry: Entry): Promise<string> {
	const page = join(stage.consumer, 'pages', entry.subpath.replaceAll(/[^\w]+/gu, '-'))
	const specifier = JSON.stringify(entry.specifier)
	writeFile(join(page, 'index.html'), BROWSER_PAGE)
	writeFile(
		join(page, 'main.js'),
		`import * as entry from ${specifier}\nglobalThis.subject = Object.keys(entry).sort()\n`,
	)
	await build({
		base: './',
		build: { emptyOutDir: true, outDir: 'bundle' },
		configFile: false,
		logLevel: 'error',
		root: page,
	})
	return join(page, 'bundle')
}

// The key set the bundled module publishes in a real browser, read off the page
// after it has loaded over a loopback server. A module that never evaluated
// publishes nothing, and a page error is raised rather than compared away.
export async function readBrowserExports(
	browser: Browser,
	bundle: string,
): Promise<readonly string[]> {
	const server = createServer((request, response) => {
		const asked = request.url === undefined || request.url === '/' ? '/index.html' : request.url
		const path = join(bundle, decodeURIComponent(asked))
		if (!path.startsWith(bundle) || !existsSync(path)) {
			response.writeHead(404)
			response.end()
			return
		}
		response.writeHead(200, { 'content-type': readContentType(path) })
		response.end(readFileSync(path))
	})
	try {
		await new Promise<void>((settle) => {
			server.listen(0, '127.0.0.1', settle)
		})
		const address = server.address()
		if (address === null || typeof address === 'string') {
			throw new Error('The bundle server bound no port')
		}
		const page = await browser.newPage()
		const failures: string[] = []
		page.on('pageerror', (error) => failures.push(String(error)))
		await page.goto(`http://127.0.0.1:${String(address.port)}/`, { waitUntil: 'load' })
		const published: unknown = await page.evaluate('globalThis.subject')
		if (failures.length > 0) throw new Error(`The bundle raised ${failures.join(' | ')}`)
		if (!isNames(published)) throw new Error('The bundled module published no name list')
		return published
	} finally {
		server.close()
	}
}

// Pack this workspace, install the archive into an isolated consumer, and read the
// published surface back off the installed tree. Every later claim reads this
// result, so a failure here is raised where it happens rather than once per entry.
export function buildStage(scratch: string): InstalledConsumerFixture {
	const packed = join(scratch, 'packed')
	const consumer = join(scratch, 'consumer')
	mkdirSync(packed, { recursive: true })
	const pack = runNpm(
		['pack', '--ignore-scripts', '--pack-destination', packed],
		ROOT,
		join(scratch, 'cache'),
	)
	if (pack.status !== 0) throw new Error(`npm pack refused this workspace: ${readOutput(pack)}`)
	const archives = readdirSync(packed).filter((name) => name.endsWith('.tgz'))
	const archive = archives[0]
	if (archives.length !== 1 || archive === undefined) {
		throw new Error(`npm pack wrote no single archive: ${archives.join(', ')}`)
	}
	writeFile(join(consumer, 'package.json'), CONSUMER_MANIFEST)
	writeFile(join(consumer, ESM_DRIVER), ESM_DRIVER_SOURCE)
	writeFile(join(consumer, CJS_DRIVER), CJS_DRIVER_SOURCE)
	const install = runNpm(
		['install', '--ignore-scripts', '--no-audit', '--no-fund', join(packed, archive)],
		consumer,
		join(scratch, 'cache'),
	)
	if (install.status !== 0) {
		throw new Error(`Installing the packed archive failed: ${readOutput(install)}`)
	}
	const name = readManifestName(join(ROOT, 'package.json'))
	const installed = join(consumer, 'node_modules', ...name.split('/'))
	const manifest = readJson(join(installed, 'package.json'))
	if (!isNonArrayObject(manifest) || !isNonArrayObject(manifest.exports)) {
		throw new Error('The installed manifest publishes no exports map')
	}
	const entries: Entry[] = []
	const targets: string[] = []
	const subpaths: string[] = []
	const undeclared: string[] = []
	const excluded: string[] = []
	for (const [subpath, entry] of Object.entries(manifest.exports)) {
		const files = collectExportTargets(entry)
		targets.push(...files)
		subpaths.push(subpath)
		const declaration = readDeclaration(entry, installed)
		// A subpath resolving no declaration is partitioned rather than dropped. It is a
		// defect when a runtime loads one of its targets for names, because a consumer
		// importing it compiles against nothing under `node16`. It is an excluded
		// publication otherwise: the `"./package.json"` manifest pointer and a stylesheet
		// are published for a reader rather than an importer.
		if (
			declaration.module === undefined &&
			declaration.commonjs === undefined &&
			declaration.browser === undefined
		) {
			if (files.some(isModule)) undeclared.push(subpath)
			else excluded.push(subpath)
			continue
		}
		const imported = resolveTarget(entry, RUNTIME_CONDITIONS.module)
		const requiredTarget = resolveTarget(entry, RUNTIME_CONDITIONS.commonjs)
		const browserTarget = resolveTarget(entry, RUNTIME_CONDITIONS.browser)
		const browser = resolvesBrowser(entry)
		const required = requiredTarget !== undefined && !(browser && requiredTarget === browserTarget)
		const commonjs = required && resolvesCommonJS(entry, installed)
		entries.push({
			subpath,
			specifier: subpath === '.' ? name : `${name}${subpath.slice(1)}`,
			mapping: entry,
			declaration: {
				module: declaration.module !== undefined,
				commonjs: declaration.commonjs !== undefined,
				browser: declaration.browser !== undefined,
			},
			browser,
			module: imported !== undefined && !(browser && imported === browserTarget),
			commonjs,
			required,
		})
	}
	return { consumer, installed, archives, entries, subpaths, undeclared, excluded, targets }
}

/** Holds the one-case module a spawned fixture run executes in each of its projects. */
export const PASSING_CASE_SOURCE = `import { expect, it } from 'vitest'

it('passes', () => {
	expect(1 + 1).toBe(2)
})
`

/** Holds the installed Vitest command-line entry a fixture run spawns through `process.execPath`. */
export const VITEST_ENTRY = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs')

/**
 * Holds the reporter flags every `@orkestrel/capture` stage passes: the dot and JSON reporters, the
 * JSON report file, and the progress file.
 */
export const CAPTURE_FLAGS: readonly string[] = Object.freeze([
	'--reporter=dot',
	'--reporter=json',
	'--outputFile.json=report.json',
	'--outputFile.progress=progress.jsonl',
])

/** Holds `undefined` overrides clearing all `std-env` agent detection keys. */
export const AGENT_ENVIRONMENT_CLEAR: Readonly<Record<string, undefined>> = Object.freeze({
	AI_AGENT: undefined,
	CLAUDECODE: undefined,
	CLAUDE_CODE: undefined,
	REPL_ID: undefined,
	GEMINI_CLI: undefined,
	CODEX_SANDBOX: undefined,
	CODEX_THREAD_ID: undefined,
	OPENCODE: undefined,
	AUGMENT_AGENT: undefined,
	GOOSE_PROVIDER: undefined,
	JUNIE_DATA: undefined,
	JUNIE_SHIM_PATH: undefined,
	COPILOT_AGENT: undefined,
	COPILOT_CLI: undefined,
	CURSOR_AGENT: undefined,
	EDITOR: undefined,
	TERM_PROGRAM: undefined,
})

/**
 * Builds an environment override record clearing all `std-env` agent detection signals and
 * applying any optional test overrides.
 *
 * @param overrides - Optional environment variables merged after clearing agent detection keys.
 * @returns A clean environment override record for `runVitestFixture`.
 */
export function createCleanAgentEnvironment(
	overrides?: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string | undefined>> {
	const pathEntry = Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')
	const sanitizedPath =
		pathEntry !== undefined && pathEntry[1] !== undefined && /\.pi[\\/]agent/u.test(pathEntry[1])
			? {
					PATH: pathEntry[1]
						.split(delimiter)
						.filter((segment) => !/\.pi[\\/]agent/u.test(segment))
						.join(delimiter),
				}
			: {}
	return { ...AGENT_ENVIRONMENT_CLEAR, ...sanitizedPath, ...overrides }
}

/** Names the package a fixture configuration imports the built server entry from. */
export const SERVER_FIXTURE_PACKAGE = 'built-server'

/**
 * Allocates a scratch directory under the workspace's `tmp/` and builds the server entry from source
 * into its `node_modules` as the package `SERVER_FIXTURE_PACKAGE`, so a configuration written there
 * imports the entry by that name. A failed build removes the directory before it rethrows.
 *
 * @remarks Neither Vite config loader resolves the workspace's `@src/*` aliases, so a configuration
 * a spawned Vitest loads reaches the current source only through this build, which reads the
 * aliases from `tsconfig.json` and leaves every installed package external. The config bundler
 * inlines a module a file URL names into every evaluation of the configuration, and keeps a bare
 * specifier external as one module instance, as it does for a consumer's installed package. The
 * directory sits under the workspace so the spawned run resolves `vitest` and the entry's externals
 * from the workspace's `node_modules`.
 */
export async function createServerFixture(prefix: string): Promise<ScratchInterface> {
	mkdirSync(join(ROOT, 'tmp'), { recursive: true })
	const scratch = createScratch({ parent: join(ROOT, 'tmp'), prefix })
	const output = join(scratch.path, 'node_modules', SERVER_FIXTURE_PACKAGE)
	try {
		await build({
			build: {
				emptyOutDir: true,
				minify: false,
				outDir: output,
				rolldownOptions: { output: { entryFileNames: 'index.mjs' } },
				ssr: join(ROOT, 'src', 'server', 'index.ts'),
			},
			configFile: false,
			logLevel: 'error',
			resolve: { tsconfigPaths: true },
			root: ROOT,
		})
	} catch (error) {
		scratch.destroy()
		throw error
	}
	scratch.write(
		join(output, 'package.json'),
		`${JSON.stringify({ name: SERVER_FIXTURE_PACKAGE, type: 'module', exports: './index.mjs' })}\n`,
	)
	return scratch
}

/**
 * Renders a fixture configuration shaped like a capture wrapper's output: root `plugins` and two
 * `test.projects` functions, `alpha` and `beta`, each running the one passing case.
 *
 * @remarks The root `plugins` always mount a recorder plugin, whose reporter writes the number of
 * `ProgressReporter` instances the run holds to `instances.json` at `onInit`, after Vitest has built
 * every reporter. A plugin adds it, because command-line `--reporter` flags replace the reporters a
 * configuration lists. The recorder counts by constructor name rather than by the brand the
 * reporter carries, so it counts every copy's instances without reading the mechanism under test.
 */
export function renderPluginConfig(options: PluginFixtureOptions): string {
	const mounted = options.projects ? 'plugins: [plugin], ' : ''
	const specifier = options.path
		? `./node_modules/${SERVER_FIXTURE_PACKAGE}/index.mjs`
		: SERVER_FIXTURE_PACKAGE
	return [
		"import { writeFileSync } from 'node:fs'",
		`import { createProgressPlugin, ProgressReporter } from '${specifier}'`,
		'',
		'const plugin = createProgressPlugin()',
		'const recorder = {',
		'\tonInit(vitest) {',
		"\t\tconst count = vitest.config.reporters.filter((entry) => entry?.constructor?.name === 'ProgressReporter').length",
		"\t\twriteFileSync('instances.json', JSON.stringify(count))",
		'\t},',
		'}',
		"const recording = { name: 'recorder', configureVitest: ({ vitest }) => { vitest.config.reporters.push(recorder) } }",
		'',
		'export default {',
		`\tplugins: [${options.root ? 'plugin, ' : ''}recording],`,
		'\ttest: {',
		...(options.listed ? ['\t\treporters: [new ProgressReporter()],'] : []),
		...(options.named
			? ["\t\toutputFile: { json: 'report.json', progress: 'progress.jsonl' },"]
			: []),
		`\t\tprojects: ['alpha', 'beta'].map((name) => () => ({ ${mounted}test: { name, include: ['one.test.js'] } })),`,
		'\t},',
		'}',
		'',
	].join('\n')
}

/**
 * Runs the installed Vitest through `process.execPath` in a scratch directory over a fixture
 * configuration and the one passing case, and reads the progress file and JSON report it wrote.
 *
 * @param environment - Optional environment overrides merged after clearing inherited Vitest,
 * progress-file, and explicitly cleared keys (an `undefined` value omits an inherited variable).
 * @remarks The outer run's `VITEST` variables and its `ORKESTREL_PROGRESS_FILE` variable, in any
 * letter case, stay behind, so the spawned run starts as a consumer's would.
 */
export function runVitestFixture(
	scratch: ScratchInterface,
	config: string,
	flags: readonly string[],
	environment?: Readonly<Record<string, string | undefined>>,
): VitestFixtureRun {
	scratch.write('vitest.config.mjs', config)
	scratch.write('one.test.js', PASSING_CASE_SOURCE)
	const cleared = new Set(
		environment === undefined ? [] : Object.keys(environment).map((key) => key.toLowerCase()),
	)
	const inherited = Object.entries(process.env).filter(
		([name]) =>
			!name.startsWith('VITEST') &&
			name.toLowerCase() !== 'orkestrel_progress_file' &&
			!cleared.has(name.toLowerCase()),
	)
	const overrides =
		environment === undefined
			? []
			: Object.entries(environment).filter(([, value]) => value !== undefined)
	const env = Object.fromEntries([...inherited, ...overrides])
	const result = spawnSync(
		process.execPath,
		[VITEST_ENTRY, 'run', '--config', 'vitest.config.mjs', ...flags],
		{ cwd: scratch.path, encoding: 'utf8', env, windowsHide: true },
	)
	const instances = scratch.read('instances.json')
	return {
		result,
		progress: scratch.read('progress.jsonl'),
		report: scratch.read('report.json'),
		instances: instances === undefined ? undefined : Number(instances),
	}
}

// Installing the packed archive resolves its own runtime dependencies, so an
// unreachable registry leaves nothing to measure. Under release that is the gate
// failing; anywhere else the suite skips and names the mechanism it wanted.
//
// A module that throws while loading never reaches the `afterAll` it registered,
// so every throw here removes the scratch tree on its way out.
export function openStage(scratch: string, release: boolean): InstalledConsumerFixture | undefined {
	try {
		const cache = join(scratch, 'cache')
		mkdirSync(cache, { recursive: true })
		if (runNpm(PING, ROOT, cache).status !== 0) {
			if (!release) return undefined
			throw new Error(
				'The release gate requires a reachable npm registry, and npm ping did not answer',
			)
		}
		return buildStage(scratch)
	} catch (error) {
		rmSync(scratch, { force: true, recursive: true })
		throw error
	}
}

// The staged consumer, or a skip naming what the run could not reach. `it.skipIf`
// carries no reason, so the gate sits here where the test context can state one.
export function requireStage(
	context: TestContext,
	stage: InstalledConsumerFixture | undefined,
): InstalledConsumerFixture {
	if (stage === undefined) {
		return context.skip('`npm ping` did not answer, so nothing was packed or installed')
	}
	return stage
}

/**
 * Holds the test modules a nested progress run executes without a bail. The `waits` suite's first
 * case writes a flag when it starts, and `fails first` waits for that flag before it throws.
 */
export const PROGRESS_MODULES: Readonly<Record<string, string>> = Object.freeze({
	'fails.test.js': [
		"import { existsSync, watch } from 'node:fs'",
		'',
		"it('fails first', async () => {",
		"\tconst flag = new URL('./started.flag', import.meta.url)",
		'\tawait new Promise((done) => {',
		"\t\tconst watcher = watch(new URL('.', import.meta.url), () => {",
		'\t\t\tif (existsSync(flag)) done(watcher.close())',
		'\t\t})',
		'\t\tif (existsSync(flag)) done(watcher.close())',
		'\t})',
		"\tthrow new Error('planted failure')",
		'})',
		'',
	].join('\n'),
	'waits.test.js': [
		"import { writeFileSync } from 'node:fs'",
		'',
		"describe('waits', () => {",
		"\tit('runs long', () => {",
		"\t\twriteFileSync(new URL('./started.flag', import.meta.url), '')",
		'\t})',
		"\tit('follows', () => {})",
		"\tit('trails', () => {})",
		'})',
		"it('kept by the filter', () => {})",
		'',
	].join('\n'),
})

/**
 * Holds the test modules a nested bail run executes. The `waits` suite's first case writes the flag
 * and then waits on its own abort signal, which only the bail's cancel ends, so the bail always cuts
 * the suite off part-way through.
 */
export const PROGRESS_BAIL_MODULES: Readonly<Record<string, string>> = Object.freeze({
	...PROGRESS_MODULES,
	'waits.test.js': [
		"import { writeFileSync } from 'node:fs'",
		'',
		"describe('waits', () => {",
		"\tit('runs long', async ({ signal }) => {",
		"\t\twriteFileSync(new URL('./started.flag', import.meta.url), '')",
		"\t\tawait new Promise((done) => signal.addEventListener('abort', done))",
		'\t})',
		"\tit('follows', () => {})",
		"\tit('trails', () => {})",
		'})',
		"it('kept by the filter', () => {})",
		'',
	].join('\n'),
})

/**
 * Holds the bail modules with a case after `fails first` in its own module. The worker cancels as
 * soon as `fails first` fails, so that case never starts and Vitest reports it `pending`, while the
 * `waits` suite's cases report `skipped`.
 */
export const PROGRESS_PENDING_MODULES: Readonly<Record<string, string>> = Object.freeze({
	...PROGRESS_BAIL_MODULES,
	'fails.test.js': `${PROGRESS_BAIL_MODULES['fails.test.js'] ?? ''}it('follows the failure', () => {})\n`,
})

/**
 * Holds a module that throws while it is imported, beside a case that waits until the progress file
 * holds that module's collection error and then fails, so the collection failure always comes first.
 */
export const PROGRESS_BROKEN_MODULES: Readonly<Record<string, string>> = Object.freeze({
	'broken.test.js': "throw new Error('broken import')\n",
	'fails.test.js': [
		"import { existsSync, readFileSync, watch } from 'node:fs'",
		'',
		"it('fails after the broken import', async () => {",
		"\tconst progress = new URL('./progress.jsonl', import.meta.url)",
		'\tawait new Promise((done) => {',
		"\t\tconst watcher = watch(new URL('.', import.meta.url), () => {",
		"\t\t\tif (existsSync(progress) && readFileSync(progress, 'utf8').includes('broken import'))",
		'\t\t\t\tdone(watcher.close())',
		'\t\t})',
		"\t\tif (existsSync(progress) && readFileSync(progress, 'utf8').includes('broken import'))",
		'\t\t\tdone(watcher.close())',
		'\t})',
		"\tthrow new Error('case failure')",
		'})',
		'',
	].join('\n'),
})

/** Configures one nested Vitest run a progress proof drives. */
export interface ProgressFixtureOptions {
	/** Lists the reporters the nested run uses. */
	readonly reporters: ReadonlyArray<'dot' | 'json' | Reporter>
	/** Holds the nested run's `bail` setting. */
	readonly bail?: number
	/** Holds the nested run's case-name filter. */
	readonly pattern?: string
	/** If `true`, the nested run also loads a config file through the module runner. */
	readonly loader?: boolean
	/** If `false`, the nested run names no progress file. Default: `true`. */
	readonly named?: boolean
	/** If `true`, runs the nested Vitest suite inside headless Chromium Browser Mode. */
	readonly browser?: boolean
	/** Optional `onConsoleLog` filter installed on the nested Vitest configuration before startup. */
	readonly onConsoleLog?: ProgressConsoleFilter
	/**
	 * Holds the test modules the nested run executes. Default: `PROGRESS_BAIL_MODULES` under a bail,
	 * `PROGRESS_MODULES` otherwise.
	 */
	readonly modules?: Readonly<Record<string, string>>
}

/** Holds what one nested progress run wrote. */
export interface ProgressFixtureResult {
	/** Holds the progress file text, or `undefined` when no file was written. */
	readonly progress: string | undefined
	/** Holds the JSON report text, or `undefined` when no report was written. */
	readonly report: string | undefined
}

/**
 * Records the progress file and JSON report one nested Vitest run writes.
 *
 * @remarks The run sits in its own scratch directory, uses Vitest globals so the modules import
 * only `node:` modules, runs two files at once, and restores the process exit code a failing run
 * sets.
 */
export async function recordProgressRun(
	options: ProgressFixtureOptions,
): Promise<ProgressFixtureResult> {
	const modules =
		options.modules ?? (options.bail === undefined ? PROGRESS_MODULES : PROGRESS_BAIL_MODULES)
	if (options.browser === true) mkdirSync(join(ROOT, 'tmp'), { recursive: true })
	const scratch = createScratch({
		...(options.browser === true ? { parent: join(ROOT, 'tmp') } : {}),
		prefix: 'progress-',
		files: options.loader
			? { ...modules, 'vitest.config.mjs': 'export default { test: { globals: true } }\n' }
			: modules,
	})
	const exit = process.exitCode
	try {
		const { createVitest } = await import('vitest/node')
		const instances: NonNullable<
			NonNullable<Parameters<typeof createVitest>[1]>['browser']
		>['instances'] = [{ browser: 'chromium', headless: true }]
		const browser =
			options.browser === true
				? {
						enabled: true,
						provider: (await import('@vitest/browser-playwright')).playwright(
							resolveBrowser(resolvePinnedBrowser(), process.platform, process.env),
						),
						instances,
					}
				: undefined
		const vitest = await createVitest('test', {
			root: scratch.path,
			config: options.loader ? 'vitest.config.mjs' : false,
			...(options.loader ? { configLoader: 'runner' } : {}),
			watch: false,
			globals: true,
			maxWorkers: 2,
			include: ['*.test.js'],
			reporters: [...options.reporters],
			outputFile:
				options.named === false
					? { json: 'report.json' }
					: { progress: 'progress.jsonl', json: 'report.json' },
			...(options.bail === undefined ? {} : { bail: options.bail }),
			...(options.pattern === undefined ? {} : { testNamePattern: options.pattern }),
			...(options.onConsoleLog === undefined ? {} : { onConsoleLog: options.onConsoleLog }),
			...(browser === undefined
				? {}
				: {
						browser,
						optimizeDeps: { include: ['@orkestrel/contract'] },
						resolve: {
							alias: {
								'@orkestrel/test/browser': join(ROOT, 'src', 'browser', 'index.ts'),
								'@src/core': join(ROOT, 'src', 'core', 'index.ts'),
							},
						},
					}),
		})
		try {
			await vitest.start()
		} finally {
			await vitest.close()
		}
		return { progress: scratch.read('progress.jsonl'), report: scratch.read('report.json') }
	} finally {
		process.exitCode = exit
		scratch.destroy()
	}
}

/**
 * Builds the text a progress file holds for a list of events, one JSON line each.
 *
 * @param events - The events to write.
 * @returns The lines, each ending in a line feed.
 */
export function buildProgressText(events: readonly ProgressEvent[]): string {
	return events.map((event) => `${JSON.stringify(event)}\n`).join('')
}

/** Holds the wall-clock origin the progress fixtures' `init` lines carry. */
export const PROGRESS_WALL = 1_000_000

/**
 * Holds a finished bail run in which the first cancel line precedes the result of the failure that
 * caused it, a second failure arrives after the cancel, and two cases report a bail-cut skip.
 */
export const PROGRESS_BAIL_EVENTS: readonly ProgressEvent[] = Object.freeze([
	{ event: 'init', version: 2, wall: PROGRESS_WALL, bail: 1, time: 0, pid: 7 },
	{
		event: 'start',
		specifications: [
			{ project: 'unit', module: 'fails.test.js' },
			{ project: 'unit', module: 'waits.test.js' },
		],
		time: 200,
		pid: 7,
	},
	{
		event: 'collected',
		project: 'unit',
		module: 'fails.test.js',
		planned: 1,
		errors: [],
		time: 10_000,
		pid: 7,
	},
	{
		event: 'collected',
		project: 'unit',
		module: 'waits.test.js',
		planned: 3,
		errors: [],
		time: 11_000,
		pid: 7,
	},
	{ event: 'ready', project: 'unit', id: 'a0', name: 'fails first', time: 12_000, pid: 7 },
	{ event: 'ready', project: 'unit', id: 'b0', name: 'runs long', time: 12_100, pid: 7 },
	{ event: 'cancel', reason: 'test-failure', wall: PROGRESS_WALL + 50_000, time: 50_000, pid: 7 },
	{
		event: 'case',
		project: 'unit',
		module: 'fails.test.js',
		id: 'a0',
		name: 'fails first',
		state: 'failed',
		duration: 38_000,
		start: PROGRESS_WALL + 12_000,
		errors: [{ message: 'Error: planted failure', location: 'fails.test.js:1:40' }],
		time: 50_500,
		pid: 7,
	},
	{ event: 'cancel', reason: 'test-failure', wall: PROGRESS_WALL + 50_000, time: 50_600, pid: 7 },
	{
		event: 'case',
		project: 'unit',
		module: 'waits.test.js',
		id: 'b0',
		name: 'runs long',
		state: 'failed',
		duration: 40_000,
		start: PROGRESS_WALL + 12_100,
		errors: [{ message: 'Error: cut off' }],
		time: 53_000,
		pid: 7,
	},
	{
		event: 'case',
		project: 'unit',
		module: 'waits.test.js',
		id: 'b1',
		name: 'follows',
		state: 'skipped',
		time: 53_100,
		pid: 7,
	},
	{
		event: 'case',
		project: 'unit',
		module: 'waits.test.js',
		id: 'b2',
		name: 'trails',
		state: 'skipped',
		time: 53_200,
		pid: 7,
	},
	{
		event: 'module',
		project: 'unit',
		module: 'fails.test.js',
		state: 'failed',
		duration: 40_000,
		time: 53_300,
		pid: 7,
	},
	{
		event: 'module',
		project: 'unit',
		module: 'waits.test.js',
		state: 'failed',
		duration: 42_000,
		time: 53_400,
		pid: 7,
	},
	{ event: 'end', reason: 'interrupted', overhead: 1.25, unhandled: [], time: 54_000, pid: 7 },
])

/**
 * Holds a live full run over two projects: two cases passed in `light`, one is running, and the
 * `dark` project's module is not yet collected.
 */
export const PROGRESS_LIVE_EVENTS: readonly ProgressEvent[] = Object.freeze([
	{ event: 'init', version: 2, wall: PROGRESS_WALL, bail: 0, time: 0, pid: 9 },
	{
		event: 'start',
		specifications: [
			{ project: 'light', module: 'journey.test.ts' },
			{ project: 'dark', module: 'journey.test.ts' },
		],
		time: 10,
		pid: 9,
	},
	{
		event: 'collected',
		project: 'light',
		module: 'journey.test.ts',
		planned: 4,
		errors: [],
		time: 50,
		pid: 9,
	},
	{ event: 'ready', project: 'light', id: 'c0', name: 'opens', time: 100, pid: 9 },
	{
		event: 'case',
		project: 'light',
		module: 'journey.test.ts',
		id: 'c0',
		name: 'opens',
		state: 'passed',
		duration: 100,
		start: PROGRESS_WALL + 100,
		time: 200,
		pid: 9,
	},
	{ event: 'ready', project: 'light', id: 'c1', name: 'saves', time: 200, pid: 9 },
	{
		event: 'case',
		project: 'light',
		module: 'journey.test.ts',
		id: 'c1',
		name: 'saves',
		state: 'passed',
		duration: 100,
		start: PROGRESS_WALL + 200,
		time: 300,
		pid: 9,
	},
	{ event: 'ready', project: 'light', id: 'c2', name: 'closes', time: 310, pid: 9 },
])

/**
 * Holds a finished full run in which one module fails to collect before another module's case
 * fails.
 */
export const PROGRESS_BROKEN_EVENTS: readonly ProgressEvent[] = Object.freeze([
	{ event: 'init', version: 2, wall: PROGRESS_WALL, bail: 0, time: 0, pid: 5 },
	{
		event: 'start',
		specifications: [
			{ project: 'unit', module: 'broken.test.js' },
			{ project: 'unit', module: 'fine.test.js' },
		],
		time: 10,
		pid: 5,
	},
	{
		event: 'collected',
		project: 'unit',
		module: 'broken.test.js',
		planned: 0,
		errors: [{ message: 'Error: broken import', location: 'broken.test.js:1:7' }],
		time: 5_000,
		pid: 5,
	},
	{
		event: 'collected',
		project: 'unit',
		module: 'fine.test.js',
		planned: 1,
		errors: [],
		time: 5_100,
		pid: 5,
	},
	{ event: 'ready', project: 'unit', id: 'f0', name: 'adds', time: 5_200, pid: 5 },
	{
		event: 'case',
		project: 'unit',
		module: 'fine.test.js',
		id: 'f0',
		name: 'adds',
		state: 'failed',
		duration: 100,
		start: PROGRESS_WALL + 5_200,
		errors: [{ message: 'Error: later' }],
		time: 6_300,
		pid: 5,
	},
	{ event: 'end', reason: 'failed', overhead: 0.75, unhandled: [], time: 7_000, pid: 5 },
])

/**
 * Compiles one installed consumer probe and absent-subpath control per resolution and format pair.
 */
export function checkDistributionResolutions(
	stage: InstalledConsumerFixture,
	resolutions: readonly DistributionResolution[],
	formats: ReadonlyArray<readonly [extension: string, format: Format]>,
): { readonly reported: readonly string[]; readonly silent: readonly string[] } {
	const name = readManifestName(join(stage.installed, 'package.json'))
	const reported: string[] = []
	const silent: string[] = []
	for (const driver of resolutions) {
		for (const [extension, format] of formats) {
			const written = selectEntries(stage.entries, driver.conditions[format])
			if (written.length === 0) continue
			const label = `${driver.label}.${extension}`
			const probe = `probe.${label}`
			const specifiers = written.map((entry) => entry.specifier)
			writeConsumerProbe(stage, probe, specifiers)
			const project = writeProject(stage, probe, driver, [`./${probe}`])
			for (const message of checkProject(stage, project)) {
				reported.push(`${label}: ${message}`)
			}
			const control = `control.${label}`
			writeConsumerProbe(stage, control, [`${name}${ABSENT_SUBPATH}`])
			const refused = writeProject(stage, control, driver, [`./${control}`])
			if (checkProject(stage, refused).length === 0) silent.push(label)
		}
	}
	return { reported, silent }
}

/**
 * Closes an HTTP server if it is still listening and settles once its handle closes.
 */
export async function closeListeningServer(server: Server): Promise<void> {
	if (!server.listening) return
	await new Promise<void>((resolveClose, rejectClose) => {
		server.close((error) => {
			if (error === undefined) resolveClose()
			else rejectClose(error)
		})
	})
}

/**
 * Stops a spawned child process that is still alive and removes its temporary root directory.
 */
export async function cleanupHeldProcess(child: ChildProcess, root: string): Promise<void> {
	if (child.exitCode === null && child.signalCode === null) {
		child.kill()
		await once(child, 'exit').catch(() => {})
	}
	if (existsSync(root)) rmSync(root, { force: true, recursive: true })
}

/** Records `exit` subscriptions and `kill` signals on an inert child handle fixture. */
export class TestChildHandle implements ChildHandle {
	#events = new EventEmitter()
	#exitCode: number | null
	#signalCode: NodeJS.Signals | null
	#pid: number
	#killed = 0

	constructor(exitCode: number | null = null, signalCode: NodeJS.Signals | null = null, pid = 1) {
		this.#exitCode = exitCode
		this.#signalCode = signalCode
		this.#pid = pid
	}

	get exitCode(): number | null {
		return this.#exitCode
	}

	get signalCode(): NodeJS.Signals | null {
		return this.#signalCode
	}

	get pid(): number {
		return this.#pid
	}

	get killed(): number {
		return this.#killed
	}

	get exitListeners(): number {
		return this.#events.listenerCount('exit')
	}

	once(event: 'exit', listener: () => void): this {
		this.#events.once(event, listener)
		return this
	}

	off(event: 'exit', listener: () => void): this {
		this.#events.off(event, listener)
		return this
	}

	kill(): boolean {
		this.#killed++
		return true
	}
}

/** Points to the repository's Markdown decision matrix fixtures. */
export const MATRIX_FIXTURES_DIRECTORY = resolve(
	dirname(fileURLToPath(import.meta.url)),
	'fixtures',
	'matrices',
)

/** Lists every progress file destination state at reporter initialization. */
export const PROGRESS_DESTINATIONS = Object.freeze(['absent', 'primary', 'duplicate'] as const)

/** Names one progress file destination state at reporter initialization. */
export type ProgressDestination = (typeof PROGRESS_DESTINATIONS)[number]

/** Lists every lifecycle phase a progress reporter occupies. */
export const PROGRESS_REPORTER_PHASES = Object.freeze(['idle', 'suppressed', 'active'] as const)

/** Names the lifecycle phase a progress reporter occupies. */
export type ProgressReporterPhase = (typeof PROGRESS_REPORTER_PHASES)[number]

/** Lists every lifecycle event a progress reporter accepts. */
export const PROGRESS_REPORTER_EVENTS = Object.freeze(['open', 'queue', 'report'] as const)

/** Names one lifecycle event a progress reporter accepts. */
export type ProgressReporterEvent = (typeof PROGRESS_REPORTER_EVENTS)[number]

/** Declares spoken-prose grounding rules keyed by matrix scope name. */
export const MATRIX_SPOKEN_RULES: Readonly<
	Record<string, ReadonlyArray<readonly [RegExp, readonly string[]]>>
> = Object.freeze({
	journal: Object.freeze([
		[/\bStarting\b|\bRestarting\b/u, ['event']],
		[/\bRecording\b|\bStopping\b/u, ['event']],
	] as const),
	portfolio: Object.freeze([
		[/\bunregistered\b/iu, ['from']],
		[/\bunrolled\b/iu, ['unrolled']],
		[/\bdisabled\b|\benabled\b/iu, ['enabled']],
		[/\bprojection\b|\bprojected\b/iu, ['projection']],
	] as const),
	storage: Object.freeze([
		[/\bquota\b/iu, ['quota']],
		[/\bSecurityError\b/u, ['reads', 'writes']],
		[/\bQuotaExceededError\b/u, ['quota', 'operation']],
		[/\bremoveItem\b/u, ['operation']],
	] as const),
	progress: Object.freeze([
		[/\bwithout a progress destination\b/iu, ['event', 'destination']],
		[/\bprimary\b|\bduplicate\b/iu, ['destination']],
		[/\bOpening\b|\bQueueing\b|\bReporting\b/u, ['event']],
		[/\bbail count\b/iu, ['budgeted']],
		[/\brenderProgress\b/u, ['relation']],
	] as const),
	row: Object.freeze([
		[/\bunit\b/iu, ['unit']],
		[/\beffect\b/iu, ['effect']],
		[/\bscope\b/iu, ['scope']],
		[/\bmessage\b/iu, ['message']],
		[/\bwhy\b/iu, ['rationale']],
		[/\boutcomes?\b/iu, ['outcomes']],
	] as const),
})

/** Creates an in-memory `ProgressStreamInterface` recording written chunks. */
export function createProgressStream(options?: {
	readonly isTTY?: boolean
	readonly columns?: number
}): { readonly stream: ProgressStreamInterface; readonly chunks: string[] } {
	const chunks: string[] = []
	return {
		chunks,
		stream: {
			...(options?.isTTY === undefined ? {} : { isTTY: options.isTTY }),
			...(options?.columns === undefined ? {} : { columns: options.columns }),
			write(chunk) {
				chunks.push(chunk)
				return true
			},
		},
	}
}

/** Creates a real `@orkestrel/reason` logical reasoner compatible with `scanMatrixReason`. */
export function createMatrixReasonEngine(): MatrixReasonEngine {
	return createReason({ reasoners: [createLogicalReasoner()] })
}

/** Counts non-empty JSON lines written to a scratch progress file. */
function countProgressLines(scratch: ScratchInterface, file: string | undefined): number {
	if (file === undefined) return 0
	const content = scratch.read(file)
	if (content === undefined || content === '') return 0
	return content.trimEnd().split('\n').length
}

/** Applies one `ProgressReporter` lifecycle event and reports immediate write behavior. */
async function applyProgressReporterEvent(
	scratch: ScratchInterface,
	unsetVitest: Vitest,
	dupVitest: Vitest,
	reporter: ProgressReporter,
	from: ProgressReporterPhase,
	event: ProgressReporterEvent,
	destination: ProgressDestination | undefined,
	activeFile: string,
	nextFile: string,
	owned: Vitest[],
): Promise<{
	readonly writes: 'yes' | 'no'
	readonly trackedFile: string | undefined
	readonly quiescent: ProgressReporterPhase
}> {
	const baseQuiescent: ProgressReporterPhase = from === 'suppressed' ? 'suppressed' : 'idle'
	const dupBefore = countProgressLines(scratch, 'dup.jsonl')
	const activeBefore = countProgressLines(scratch, from === 'active' ? activeFile : undefined)
	if (event === 'open') {
		if (destination === 'absent') {
			reporter.onInit(unsetVitest)
			return {
				writes: 'no',
				trackedFile: undefined,
				quiescent: 'idle',
			}
		}
		if (destination === 'primary') {
			const { createVitest } = await import('vitest/node')
			const nextVitest = await createVitest('test', {
				root: scratch.path,
				config: false,
				watch: false,
				reporters: [reporter],
				outputFile: { progress: nextFile },
			})
			owned.push(nextVitest)
			reporter.onInit(nextVitest)
			return {
				writes: countProgressLines(scratch, nextFile) > 0 ? 'yes' : 'no',
				trackedFile: nextFile,
				quiescent: 'idle',
			}
		}
		reporter.onInit(dupVitest)
		const wrote =
			countProgressLines(scratch, 'dup.jsonl') > dupBefore ||
			countProgressLines(scratch, from === 'active' ? activeFile : undefined) > activeBefore
		return {
			writes: wrote ? 'yes' : 'no',
			trackedFile: from === 'active' ? activeFile : undefined,
			quiescent: 'suppressed',
		}
	}
	if (event === 'queue') {
		reporter.onTestModuleQueued()
		const wrote =
			countProgressLines(scratch, from === 'active' ? activeFile : undefined) > activeBefore
		return {
			writes: wrote ? 'yes' : 'no',
			trackedFile: from === 'active' ? activeFile : undefined,
			quiescent: baseQuiescent,
		}
	}
	reporter.onTestRunStart([])
	const wrote =
		countProgressLines(scratch, from === 'active' ? activeFile : undefined) > activeBefore
	return {
		writes: wrote ? 'yes' : 'no',
		trackedFile: from === 'active' ? activeFile : undefined,
		quiescent: baseQuiescent,
	}
}

/** Measures one `ProgressReporter` `(from, event, destination)` transition against real `Vitest` instances. */
async function probeProgressReporterCase(
	scratch: ScratchInterface,
	unsetVitest: Vitest,
	dupVitest: Vitest,
	from: ProgressReporterPhase,
	event: ProgressReporterEvent,
	destination: ProgressDestination | undefined,
): Promise<MatrixCase> {
	const chunks: string[] = []
	const reporter = new ProgressReporter({
		mode: 'line',
		stream: { write: (chunk) => chunks.push(chunk) > 0 },
	})
	const suffix = destination === undefined ? event : `${event}-${destination}`
	const activeFile = `${from}-${suffix}-initial.jsonl`
	const nextFile = `${from}-${suffix}-next.jsonl`
	const owned: Vitest[] = []
	try {
		if (from === 'suppressed') reporter.onInit(dupVitest)
		if (from === 'active') {
			const { createVitest } = await import('vitest/node')
			const initialVitest = await createVitest('test', {
				root: scratch.path,
				config: false,
				watch: false,
				reporters: [reporter],
				outputFile: { progress: activeFile },
			})
			owned.push(initialVitest)
			reporter.onInit(initialVitest)
		}
		const writeOutcome = await applyProgressReporterEvent(
			scratch,
			unsetVitest,
			dupVitest,
			reporter,
			from,
			event,
			destination,
			activeFile,
			nextFile,
			owned,
		)
		const probeBefore = countProgressLines(scratch, writeOutcome.trackedFile)
		const streamBefore = chunks.length
		if (writeOutcome.trackedFile !== undefined) {
			reporter.onTestRunStart([])
		} else {
			reporter.onTestRunEnd([], [], 'passed')
		}
		const stillActive =
			writeOutcome.trackedFile !== undefined
				? countProgressLines(scratch, writeOutcome.trackedFile) > probeBefore
				: chunks.length > streamBefore
		const to: ProgressReporterPhase = stillActive ? 'active' : writeOutcome.quiescent
		return {
			label:
				destination === undefined
					? `reporter:${from}+${event}`
					: `reporter:${from}+${event}+${destination}`,
			subject:
				destination === undefined
					? { surface: 'reporter', from, event }
					: { surface: 'reporter', from, event, destination },
			observed: { to, writes: writeOutcome.writes },
		}
	} finally {
		reporter.onTestRunEnd([], [], 'passed')
		for (const vitest of owned) await vitest.close()
	}
}

/** Collects live `MatrixCase` observations for every `ProgressReporter` `(from, event, destination)` cell. */
export async function collectProgressReporterCases(): Promise<readonly MatrixCase[]> {
	const scratch = createScratch({ prefix: 'progress-matrix-' })
	const savedExit = process.exitCode
	try {
		const { createVitest } = await import('vitest/node')
		const unsetVitest = await createVitest('test', {
			root: scratch.path,
			config: false,
			watch: false,
			reporters: [],
			outputFile: { json: 'report.json' },
		})
		const dupVitest = await createVitest('test', {
			root: scratch.path,
			config: false,
			watch: false,
			reporters: [new ProgressReporter({ mode: 'silent' })],
			outputFile: { progress: 'dup.jsonl' },
		})
		try {
			const cases: MatrixCase[] = []
			for (const from of PROGRESS_REPORTER_PHASES) {
				for (const event of PROGRESS_REPORTER_EVENTS) {
					if (event === 'open') {
						for (const destination of PROGRESS_DESTINATIONS) {
							cases.push(
								await probeProgressReporterCase(
									scratch,
									unsetVitest,
									dupVitest,
									from,
									event,
									destination,
								),
							)
						}
					} else {
						cases.push(
							await probeProgressReporterCase(
								scratch,
								unsetVitest,
								dupVitest,
								from,
								event,
								undefined,
							),
						)
					}
				}
			}
			return cases
		} finally {
			await dupVitest.close()
			await unsetVitest.close()
		}
	} finally {
		process.exitCode = savedExit
		scratch.destroy()
	}
}

/** Builds a synthetic valid `ProgressRun` carrying one failure with the chosen relation. */
function buildProgressLabelRun(relation: ProgressRelation): ProgressRun {
	const failure: ProgressFailure = {
		project: 'unit',
		module: 'sample.test.ts',
		name: 'fails cleanly',
		time: 20,
		relation,
		error: { message: 'boom' },
	}
	return {
		pid: 1,
		wall: PROGRESS_WALL,
		state: relation === 'bail' ? 'interrupted' : 'failed',
		bail: relation === 'bail' ? 1 : 0,
		elapsed: 25,
		done: 1,
		planned: 1,
		exact: true,
		rate: undefined,
		remaining: undefined,
		projects: [],
		running: [],
		cancel: undefined,
		failures: [failure],
		overhead: 0,
		unhandled: [],
		spans: [],
	}
}

/** Builds an `init` progress event for semantic case runs. */
function buildProgressInitEvent(bail: number): ProgressEvent {
	return {
		event: 'init',
		version: 2,
		wall: PROGRESS_WALL,
		bail,
		time: 0,
		pid: 1,
	}
}

/** Builds a failed `case` progress event for semantic case runs. */
function buildProgressFailedCase(
	id: string,
	time: number,
	start: number,
	duration: number,
): ProgressEvent {
	return {
		event: 'case',
		project: 'unit',
		module: 'a.test.ts',
		id,
		name: id,
		state: 'failed',
		start,
		duration,
		errors: [{ message: id }],
		time,
		pid: 1,
	}
}

/** Builds a `collected` error progress event for semantic case runs. */
function buildProgressCollectedError(module: string, time: number): ProgressEvent {
	return {
		event: 'collected',
		project: 'unit',
		module,
		planned: 0,
		errors: [{ message: `load:${module}` }],
		time,
		pid: 1,
	}
}

/** Builds an `end` progress event for semantic case runs. */
function buildProgressEndEvent(
	reason: 'passed' | 'interrupted' | 'failed',
	time = 50,
): ProgressEvent {
	return {
		event: 'end',
		reason,
		overhead: 0,
		unhandled: [],
		time,
		pid: 1,
	}
}

/** Builds a `cancel` progress event for semantic case runs. */
function buildProgressCancelEvent(wall: number, time: number): ProgressEvent {
	return {
		event: 'cancel',
		reason: 'test-failure',
		wall,
		time,
		pid: 1,
	}
}

/** Collects live `MatrixCase` observations for `computeProgressRun` and `renderProgress`. */
export function collectProgressSemanticsCases(): readonly MatrixCase[] {
	const runCases: readonly MatrixCase[] = [
		{
			label: 'run:absent',
			subject: { surface: 'run', initialized: false, ended: 'live' },
			observed: {
				status:
					computeProgressRun([buildProgressEndEvent('passed')], PROGRESS_WALL + 10)?.state ??
					'absent',
			},
		},
		{
			label: 'run:live',
			subject: { surface: 'run', initialized: true, ended: 'live' },
			observed: {
				status:
					computeProgressRun([buildProgressInitEvent(0)], PROGRESS_WALL + 10)?.state ?? 'absent',
			},
		},
		...(['passed', 'interrupted', 'failed'] as const).map((reason) => ({
			label: `run:${reason}`,
			subject: { surface: 'run', initialized: true, ended: reason },
			observed: {
				status:
					computeProgressRun(
						[buildProgressInitEvent(0), buildProgressEndEvent(reason)],
						PROGRESS_WALL + 10,
					)?.state ?? 'absent',
			},
		})),
	]

	const firstRun = requireValue(
		computeProgressRun(
			[
				buildProgressInitEvent(0),
				buildProgressFailedCase('c1', 10, 1_000, 5),
				buildProgressEndEvent('failed'),
			],
			PROGRESS_WALL,
		),
	)
	const withinBailRun = requireValue(
		computeProgressRun(
			[
				buildProgressInitEvent(2),
				buildProgressFailedCase('c1', 10, 1_000, 5),
				buildProgressCancelEvent(PROGRESS_WALL + 100, 15),
				buildProgressFailedCase('c2', 20, 1_110, 5),
				buildProgressEndEvent('interrupted'),
			],
			PROGRESS_WALL,
		),
	)
	const triggerAfterCollectRun = requireValue(
		computeProgressRun(
			[
				buildProgressInitEvent(1),
				buildProgressCollectedError('broken.test.ts', 5),
				buildProgressCancelEvent(PROGRESS_WALL + 10, 8),
				buildProgressFailedCase('c1', 20, 1_020, 5),
				buildProgressEndEvent('interrupted'),
			],
			PROGRESS_WALL,
		),
	)
	const uncancelledSecondRun = requireValue(
		computeProgressRun(
			[
				buildProgressInitEvent(0),
				buildProgressFailedCase('c1', 10, 1_000, 5),
				buildProgressFailedCase('c2', 20, 1_010, 5),
				buildProgressEndEvent('failed'),
			],
			PROGRESS_WALL,
		),
	)
	const beforeCancelRun = requireValue(
		computeProgressRun(
			[
				buildProgressInitEvent(1),
				buildProgressFailedCase('c1', 10, PROGRESS_WALL + 1, 5),
				buildProgressFailedCase('c2', 12, PROGRESS_WALL + 2, 5),
				buildProgressCancelEvent(PROGRESS_WALL + 50, 15),
				buildProgressEndEvent('interrupted'),
			],
			PROGRESS_WALL,
		),
	)
	const afterCancelRun = requireValue(
		computeProgressRun(
			[
				buildProgressInitEvent(1),
				buildProgressFailedCase('c1', 10, PROGRESS_WALL + 1, 5),
				buildProgressCancelEvent(PROGRESS_WALL + 20, 15),
				buildProgressFailedCase('c2', 25, PROGRESS_WALL + 22, 5),
				buildProgressEndEvent('interrupted'),
			],
			PROGRESS_WALL,
		),
	)

	const failureCases: readonly MatrixCase[] = [
		{
			label: 'failure:first',
			subject: {
				surface: 'failure',
				first: true,
				budgeted: false,
				trigger: false,
				cancelled: false,
				prior: false,
			},
			observed: { classification: requireValue(firstRun.failures[0]).relation },
		},
		{
			label: 'failure:within-bail',
			subject: {
				surface: 'failure',
				first: false,
				budgeted: true,
				trigger: false,
				cancelled: true,
				prior: false,
			},
			observed: { classification: requireValue(withinBailRun.failures[1]).relation },
		},
		{
			label: 'failure:trigger',
			subject: {
				surface: 'failure',
				first: false,
				budgeted: false,
				trigger: true,
				cancelled: true,
				prior: false,
			},
			observed: { classification: requireValue(triggerAfterCollectRun.failures[1]).relation },
		},
		{
			label: 'failure:uncancelled',
			subject: {
				surface: 'failure',
				first: false,
				budgeted: false,
				trigger: false,
				cancelled: false,
				prior: false,
			},
			observed: { classification: requireValue(uncancelledSecondRun.failures[1]).relation },
		},
		{
			label: 'failure:before-cancel',
			subject: {
				surface: 'failure',
				first: false,
				budgeted: false,
				trigger: false,
				cancelled: true,
				prior: true,
			},
			observed: { classification: requireValue(beforeCancelRun.failures[1]).relation },
		},
		{
			label: 'failure:bail',
			subject: {
				surface: 'failure',
				first: false,
				budgeted: false,
				trigger: false,
				cancelled: true,
				prior: false,
			},
			observed: { classification: requireValue(afterCancelRun.failures[1]).relation },
		},
	]

	const labelCases: readonly MatrixCase[] = PROGRESS_RELATIONS.map((relation) => {
		const rendered = renderProgress([buildProgressLabelRun(relation)])
		const heading = rendered.split('\n').find((line) => line.startsWith('  ')) ?? ''
		const prefix = heading.trim().split(' ')[0] ?? ''
		return {
			label: `label:${relation}`,
			subject: { surface: 'label', relation },
			observed: { label: prefix },
		}
	})

	return [...runCases, ...failureCases, ...labelCases]
}

/** Collects exhaustive live `MatrixCase` runs over all 1,152 `buildMatrixRow` validation cells. */
export function collectMatrixRowCases(): readonly MatrixCase[] {
	const axes = [
		{ column: 'c', part: 'condition', source: 'C' },
		{ column: 'o1', part: 'outcome', source: 'O1' },
		{ column: 'o2', part: 'outcome', source: 'O2' },
	] as const
	const header = ['id', 'c', 'o1', 'o2', 'why', 'state', 'today', 'effect', 'scope', 'message']
	const subjects = buildMatrixSubjects({
		keyword: ['holds', 'owed', 'out', 'other'],
		unit: [true, false],
		outcomes: [0, 1, 2],
		fallback: ['absent', 'distinct', 'equal'],
		effect: [true, false],
		scope: [true, false],
		message: [true, false],
		rationale: [true, false],
	})
	return subjects.map((subject, index) => {
		const keyword = String(subject.keyword)
		const unit = subject.unit === true
		const outcomes = Number(subject.outcomes)
		const fallback = String(subject.fallback)
		const effect = subject.effect === true
		const scope = subject.scope === true
		const message = subject.message === true
		const rationale = subject.rationale === true
		const word = keyword === 'other' ? 'draft' : keyword
		const stateCell = unit ? `${word} worker` : word
		const o1 = outcomes >= 1 ? 'yes' : ''
		const o2 = outcomes >= 2 ? 'ok' : ''
		const today = fallback === 'absent' ? '' : fallback === 'equal' ? 'yes' : 'no'
		const effectCell = effect ? 'restriction' : ''
		const scopeCell = scope ? 'ui' : ''
		const messageCell = message ? 'gap' : ''
		const why = rationale ? 'Explains the cell.' : ''
		const { findings } = buildMatrixRow(axes, header, [
			`row-${index + 1}`,
			'yes',
			o1,
			o2,
			why,
			stateCell,
			today,
			effectCell,
			scopeCell,
			messageCell,
		])
		return {
			label: `row-${index + 1}`,
			subject,
			observed: {
				valid: findings.length === 0 ? 'yes' : 'no',
				fault: findings[0]?.rule ?? 'clean',
			},
		}
	})
}

/** Builds clean guard subjects for `ProgressReporter` lifecycle transition scans. */
export function buildProgressReporterGuards(): readonly MatrixSubject[] {
	return PROGRESS_DESTINATIONS.map((destination) => ({ surface: 'reporter', destination }))
}

/** Lists the bounded TLA-ts concurrency specifications and their planted negative controls. */
export const TLA_CASES: readonly TLACase[] = Object.freeze([
	Object.freeze({
		name: 'portfolioAdmission',
		subjects: Object.freeze(['src/browser/captures/Portfolio.ts']),
		deadlock: false,
		invariants: Object.freeze([
			'noConcurrentPlacement',
			'observeAtMostOnce',
			'pendingClearedOnFinish',
		]),
		states: 16,
		controls: Object.freeze([
			Object.freeze({
				target: 'noConcurrentPlacement',
				from: "if (state.c1 !== 'idle') return\n\tif (state.pending === 'yes' || state.observed === 'yes') {\n\t\tstate.c1 = 'rejected'\n\t\treturn\n\t}",
				to: "if (state.c1 !== 'idle') return",
			}),
			Object.freeze({
				target: 'observeAtMostOnce',
				from: "if (state.c2 !== 'idle') return\n\tif (state.pending === 'yes' || state.observed === 'yes') {\n\t\tstate.c2 = 'rejected'\n\t\treturn\n\t}",
				to: "if (state.c2 !== 'idle') return",
			}),
			Object.freeze({
				target: 'pendingClearedOnFinish',
				from: "state.c1 = 'done'\n\tstate.activePlacements = state.activePlacements === 2 ? 1 : 0\n\tstate.observed = 'yes'\n\tstate.observedCount = state.observedCount === 0 ? 1 : 2\n\tstate.pending = 'no'",
				to: "state.c1 = 'done'\n\tstate.activePlacements = state.activePlacements === 2 ? 1 : 0\n\tstate.observed = 'yes'\n\tstate.observedCount = state.observedCount === 0 ? 1 : 2",
			}),
		]),
	}),
	Object.freeze({
		name: 'teardownLifecycle',
		subjects: Object.freeze(['src/core/Teardown.ts']),
		deadlock: false,
		invariants: Object.freeze([
			'singleActiveDestroy',
			'noEarlySecondDestroy',
			'nextWaveUnblockedAfterFailure',
		]),
		states: 16,
		controls: Object.freeze([
			Object.freeze({
				target: 'singleActiveDestroy',
				from: "if (state.tail !== 'free') return",
				to: '',
			}),
			Object.freeze({
				target: 'noEarlySecondDestroy',
				from: "if (state.tail === 'first') {\n\t\tstate.second = 'waiting'\n\t\treturn\n\t}",
				to: '',
			}),
			Object.freeze({
				target: 'nextWaveUnblockedAfterFailure',
				from: "state.firstFailed = 'yes'\n\tstate.firstRunning = 'no'\n\tstate.active = state.active === 2 ? 1 : 0\n\tstate.tail = 'free'",
				to: "state.firstFailed = 'yes'\n\tstate.firstRunning = 'no'\n\tstate.active = state.active === 2 ? 1 : 0",
			}),
		]),
	}),
	Object.freeze({
		name: 'waitAbortSleep',
		subjects: Object.freeze(['src/core/helpers.ts', 'src/server/helpers.ts']),
		deadlock: false,
		invariants: Object.freeze(['noLeakedTimer', 'noLeakedListener', 'noFullSleepAfterAbort']),
		states: 24,
		controls: Object.freeze([
			Object.freeze({
				target: 'noLeakedTimer',
				from: "if (state.timerCleared !== 'yes') return",
				to: '',
			}),
			Object.freeze({
				target: 'noLeakedListener',
				from: "if (state.listenerCleared !== 'yes') return",
				to: '',
			}),
			Object.freeze({
				target: 'noFullSleepAfterAbort',
				from: "if (state.phase !== 'sleeping') return\n\tif (state.signalAborted === 'yes') return",
				to: "if (state.phase !== 'sleeping') return",
			}),
		]),
	}),
])
