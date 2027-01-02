import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { createServer as createHTTPServer } from 'node:http'
import { connect, createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { holds } from '@orkestrel/contract'
import { describe, expect, it } from 'vitest'
import { resolveBrowser, resolvePinnedBrowser } from '../configs/browsers.js'
import { buildMatrixDefinition, createRecorder, requireValue } from '@src/core'
import { createLoopback, createScratch, readMatrix } from '@src/server'
import { FORMATS, PING, RESOLUTIONS, RUNTIME_CONDITIONS } from './setup.js'
import {
	ABSENT_SUBPATH,
	BROWSER_DRIVER,
	buildProgressReporterGuards,
	buildProgressText,
	buildStage,
	bundleEntry,
	CASE_SENSITIVE_FS,
	collectMatrixRowCases,
	collectProgressReporterCases,
	collectProgressSemanticsCases,
	createMatrixReasonEngine,
	checkDistributionResolutions,
	checkProject,
	checkSurface,
	cleanupHeldProcess,
	closeListeningServer,
	collectExportTargets,
	countSocketHandles,
	createChooserFixture,
	createServerFixture,
	declaresCommonJS,
	describeBrowser,
	DIRECTORY_LINKS,
	driveRuntime,
	ESM_DRIVER,
	ESM_DRIVER_SOURCE,
	FILE_LINKS,
	isDeclaration,
	isModule,
	isNames,
	isNonArrayObject,
	isPackageTarget,
	launchBrowser,
	matchesExitWindow,
	matchesFile,
	MATRIX_FIXTURES_DIRECTORY,
	MATRIX_SPOKEN_RULES,
	openStage,
	overrideTemporaryDirectory,
	PASSING_CASE_SOURCE,
	POSIX_MODE,
	probePermissionHold,
	PROGRESS_DESTINATIONS,
	PROGRESS_LIVE_EVENTS,
	PROGRESS_REPORTER_EVENTS,
	PROGRESS_REPORTER_PHASES,
	RAW_BYTE_NAMES,
	readBrowserExports,
	readChooserListeners,
	readContentType,
	readDeclaration,
	readDirectoryType,
	readJson,
	readManifestName,
	readOutput,
	readPackageType,
	recordProgressRun,
	renderPluginConfig,
	requireStage,
	resolveDeclaration,
	resolvePackageTarget,
	resolvesBrowser,
	resolvesCommonJS,
	resolveTarget,
	ROOT,
	runNode,
	runNpm,
	runVitestFixture,
	scanThreadStates,
	selectDrivers,
	selectEntries,
	selectUntypable,
	targetToDeclaration,
	TestChildHandle,
	TLA_CASES,
	writeConsumerProbe,
	writeFile,
	writeProject,
} from './setupServer.js'

describe('createChooserFixture', () => {
	it('provides a real tester frame with a unique input selector and a duplicate control', async () => {
		const fixture = await createChooserFixture()
		try {
			const recorder = createRecorder()
			const baseline = readChooserListeners(fixture.page, 'filechooser')
			fixture.page.on('filechooser', recorder.handler)
			expect(readChooserListeners(fixture.page, 'filechooser')).toBe(baseline + 1)
			fixture.page.off('filechooser', recorder.handler)
			expect(readChooserListeners(fixture.page, 'filechooser')).toBe(baseline)
			expect(await fixture.iframe.locator(fixture.selector).count()).toBe(1)
			expect(await fixture.iframe.locator(fixture.duplicate).count()).toBe(2)
			expect(await fixture.iframe.getByLabel('Attachments').getAttribute('type')).toBe('file')
		} finally {
			await fixture.browser.close()
		}
		expect(fixture.browser.isConnected()).toBe(false)
	})
})

// Each constant here is computed once, at import time, by calling the matching `supports*` probe
// from `@src/server` — proved against real fixtures in tests/src/server/helpers.test.ts. This
// proof does not call those probes again: it derives the same host capability through its own
// raw `node:fs` attempt on a scratch directory this file owns, so a constant that drifted from the
// probe it wraps fails here even though both sides would agree if the drift were in the probe
// itself.

describe('FILE_LINKS', () => {
	it('matches whether this host reads a file through a symbolic link', () => {
		const directory = mkdtempSync(join(tmpdir(), 'orkestrel-test-setup-file-links-'))
		try {
			const source = join(directory, 'source.txt')
			const link = join(directory, 'link.txt')
			writeFileSync(source, 'linked')
			const readable = holds(() => {
				symlinkSync(source, link, 'file')
				return readFileSync(link, 'utf8') === 'linked'
			})
			expect(FILE_LINKS).toBe(readable)
		} finally {
			rmSync(directory, { force: true, recursive: true })
		}
	})
})

describe('DIRECTORY_LINKS', () => {
	it('matches whether this host reads a directory through a symbolic link', () => {
		const directory = mkdtempSync(join(tmpdir(), 'orkestrel-test-setup-directory-links-'))
		try {
			const source = join(directory, 'source')
			const link = join(directory, 'link')
			const readable = holds(() => {
				mkdirSync(source)
				writeFileSync(join(source, 'marker.txt'), 'marked')
				symlinkSync(source, link, 'junction')
				return (
					lstatSync(link).isSymbolicLink() &&
					statSync(link).isDirectory() &&
					readFileSync(join(link, 'marker.txt'), 'utf8') === 'marked'
				)
			})
			expect(DIRECTORY_LINKS).toBe(readable)
		} finally {
			rmSync(directory, { force: true, recursive: true })
		}
	})
})

describe('POSIX_MODE', () => {
	it('matches whether this host round-trips a permission bit through chmod and stat', () => {
		const directory = mkdtempSync(join(tmpdir(), 'orkestrel-test-setup-mode-'))
		try {
			const path = join(directory, 'moded')
			mkdirSync(path, { mode: 0o700 })
			const stored = (statSync(path).mode & 0o777) === 0o700
			expect(POSIX_MODE).toBe(stored)
		} finally {
			rmSync(directory, { force: true, recursive: true })
		}
	})
})

describe('CASE_SENSITIVE_FS', () => {
	it('matches whether this host treats two names differing only by case as distinct', () => {
		const directory = mkdtempSync(join(tmpdir(), 'orkestrel-test-setup-case-'))
		try {
			const upper = join(directory, 'A')
			const lower = join(directory, 'a')
			writeFileSync(upper, 'upper')
			writeFileSync(lower, 'lower')
			const distinct =
				readFileSync(upper, 'utf8') === 'upper' && readFileSync(lower, 'utf8') === 'lower'
			expect(CASE_SENSITIVE_FS).toBe(distinct)
		} finally {
			rmSync(directory, { force: true, recursive: true })
		}
	})
})

describe('RAW_BYTE_NAMES', () => {
	it('matches whether this host accepts a filename carrying an undecodable byte', () => {
		const directory = mkdtempSync(join(tmpdir(), 'orkestrel-test-setup-bytes-'))
		try {
			const name = Buffer.concat([Buffer.from(`${directory}${sep}`), Buffer.from([0x80])])
			const accepted = holds(() => {
				writeFileSync(name, 'raw')
				return readFileSync(name, 'utf8') === 'raw'
			})
			expect(RAW_BYTE_NAMES).toBe(accepted)
		} finally {
			rmSync(directory, { force: true, recursive: true })
		}
	})
})

describe('scanThreadStates', () => {
	it('lists the threads of a process only where the host publishes its thread table', () => {
		expect(scanThreadStates(process.pid) !== undefined).toBe(existsSync('/proc/self/task'))
	})

	it.runIf(existsSync('/proc/self/task'))(
		'reads the leader of this process as live and a reaped child as unlisted',
		async () => {
			const states = requireValue(scanThreadStates(process.pid), 'this process listed no thread')
			expect(Object.keys(states)).toContain(String(process.pid))
			expect(Object.values(states).every((state) => /^[A-Za-z]$/u.test(state))).toBe(true)
			expect(['Z', 'X']).not.toContain(states[String(process.pid)])

			const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
			const pid = requireValue(child.pid, 'the spawned child reported no process id')
			await once(child, 'exit')
			expect(scanThreadStates(pid)).toBeUndefined()
		},
	)
})

describe('matchesExitWindow', () => {
	it('matches an exited leader beside a live thread and nothing else', () => {
		expect(matchesExitWindow(4100, { '4100': 'Z', '4101': 'R' })).toBe(true)
		expect(matchesExitWindow(4100, { '4100': 'Z', '4101': 'S', '4102': 'Z' })).toBe(true)
		expect(matchesExitWindow(4100, { '4100': 'Z', '4101': 'Z', '4102': 'X' })).toBe(false)
		expect(matchesExitWindow(4100, { '4100': 'S', '4101': 'R' })).toBe(false)
		expect(matchesExitWindow(4100, { '4101': 'R' })).toBe(false)
		expect(matchesExitWindow(4100, {})).toBe(false)
		expect(matchesExitWindow(4100, undefined)).toBe(false)
	})
})

describe('host and process utilities', () => {
	it('probes permission hold behavior and counts live TCP socket handles', async () => {
		expect(typeof probePermissionHold()).toBe('boolean')
		const baseline = countSocketHandles()
		expect(baseline).toBeGreaterThanOrEqual(0)
		const loopback = await createLoopback(createNetServer())
		try {
			const socket = connect(loopback.port, '127.0.0.1')
			await once(socket, 'connect')
			expect(countSocketHandles()).toBeGreaterThanOrEqual(baseline + 1)
			socket.destroy()
			await once(socket, 'close')
		} finally {
			await loopback.destroy()
		}
	})

	it('overrides temporary-directory environment variables and restores them', () => {
		const scratch = createScratch({ prefix: 'orkestrel-tmpdir-' })
		const original = tmpdir()
		const restore = overrideTemporaryDirectory(scratch.path)
		try {
			expect(tmpdir()).toBe(scratch.path)
		} finally {
			restore()
			scratch.destroy()
		}
		expect(tmpdir()).toBe(original)
	})

	it('closes listening servers cleanly and is a no-op when idle', async () => {
		const idle = createHTTPServer()
		await expect(closeListeningServer(idle)).resolves.toBeUndefined()
		const active = createHTTPServer()
		await new Promise<void>((resolveReady) => {
			active.listen(0, '127.0.0.1', resolveReady)
		})
		expect(active.listening).toBe(true)
		await closeListeningServer(active)
		expect(active.listening).toBe(false)
	})

	it('stops live child processes and deletes their root directories', async () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-cleanup-proc-'))
		writeFileSync(join(root, 'marker.txt'), 'held')
		const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
			stdio: 'ignore',
		})
		await cleanupHeldProcess(child, root)
		expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
		expect(existsSync(root)).toBe(false)

		const exited = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
		await once(exited, 'exit')
		await expect(cleanupHeldProcess(exited, root)).resolves.toBeUndefined()
	})
})

describe('distribution classifiers and file helpers', () => {
	it('classifies plain objects, name arrays, package targets, modules, declarations, and content types', () => {
		expect(isNonArrayObject({ a: 1 })).toBe(true)
		expect(isNonArrayObject([])).toBe(false)
		expect(isNonArrayObject(null)).toBe(false)
		expect(isNames(['a', 'b'])).toBe(true)
		expect(isNames(['a', 1])).toBe(false)
		expect(isPackageTarget('./dist/index.js')).toBe(true)
		expect(isPackageTarget('dist/index.js')).toBe(false)
		expect(isPackageTarget('./../escape.js')).toBe(false)
		expect(isPackageTarget('./node_modules/pkg/index.js')).toBe(false)
		expect(isModule('./dist/index.mjs')).toBe(true)
		expect(isModule('./dist/addon.node')).toBe(true)
		expect(isModule('./dist/bin')).toBe(true)
		expect(isModule('./package.json')).toBe(false)
		expect(isDeclaration('./dist/index.d.cts')).toBe(true)
		expect(isDeclaration('./dist/index.js')).toBe(false)
		expect(readContentType('index.html')).toBe('text/html')
		expect(readContentType('main.js')).toBe('text/javascript')
		expect(readContentType('style.css')).toBe('text/css')
		expect(readContentType('map.json')).toBe('application/json')
		expect(readContentType('asset.bin')).toBe('application/octet-stream')
	})

	it('reads and writes JSON manifests, files, and subprocess outputs cleanly', () => {
		const scratch = createScratch({ prefix: 'orkestrel-json-' })
		try {
			const manifestPath = join(scratch.path, 'nested', 'package.json')
			writeFile(manifestPath, JSON.stringify({ name: '@fixture/pkg', type: 'module' }))
			expect(matchesFile(manifestPath)).toBe(true)
			expect(matchesFile(join(scratch.path, 'nested'))).toBe(false)
			expect(readJson(manifestPath)).toStrictEqual({ name: '@fixture/pkg', type: 'module' })
			expect(readManifestName(manifestPath)).toBe('@fixture/pkg')
			const missingNamePath = join(scratch.path, 'nameless.json')
			writeFile(missingNamePath, '{}')
			expect(() => readManifestName(missingNamePath)).toThrow('declares no package name')

			const result = runNode(['-e', "process.stdout.write('hello ')"], scratch.path)
			expect(readOutput(result)).toBe('hello')
			const npmVersion = runNpm(['--version'], scratch.path, join(scratch.path, 'npm-cache'))
			expect(npmVersion.status).toBe(0)
		} finally {
			scratch.destroy()
		}
	})

	it('resolves package export conditions, targets, declarations, and module scopes', () => {
		const scratch = createScratch({ prefix: 'orkestrel-resolve-' })
		try {
			const installed = join(scratch.path, 'pkg')
			writeFile(join(installed, 'package.json'), JSON.stringify({ name: 'pkg', type: 'module' }))
			writeFile(join(installed, 'dist/esm/index.mjs'), 'export const a = 1\n')
			writeFile(join(installed, 'dist/esm/index.d.mts'), 'export declare const a: number\n')
			writeFile(join(installed, 'dist/cjs/index.cjs'), 'exports.a = 1\n')
			writeFile(join(installed, 'dist/cjs/index.d.cts'), 'export declare const a: number\n')
			writeFile(join(installed, 'dist/cjs/package.json'), JSON.stringify({ type: 'commonjs' }))
			writeFile(join(installed, 'dist/src/browser/index.js'), 'export const b = 2\n')
			writeFile(join(installed, 'dist/src/browser/index.d.ts'), 'export declare const b: number\n')

			const rootEntry = {
				import: { types: './dist/esm/index.d.mts', default: './dist/esm/index.mjs' },
				require: { types: './dist/cjs/index.d.cts', default: './dist/cjs/index.cjs' },
			}
			const browserEntry = {
				browser: {
					types: './dist/src/browser/index.d.ts',
					default: './dist/src/browser/index.js',
				},
			}
			expect(resolvePackageTarget(rootEntry, RUNTIME_CONDITIONS.module)).toStrictEqual({
				target: './dist/esm/index.mjs',
			})
			expect(resolveTarget(rootEntry, RUNTIME_CONDITIONS.commonjs)).toBe('./dist/cjs/index.cjs')
			expect(targetToDeclaration('./dist/cjs/index.cjs', installed)).toBe('./dist/cjs/index.d.cts')
			expect(resolveDeclaration(rootEntry, ['types', 'import'], installed)).toBe(
				'./dist/esm/index.d.mts',
			)
			expect(readPackageType(installed, './dist/cjs/index.cjs')).toBe('commonjs')
			expect(readDirectoryType(installed, join(installed, 'dist/esm'))).toBe('module')
			expect(resolvesBrowser(browserEntry)).toBe(true)
			expect(resolvesBrowser(rootEntry)).toBe(false)
			expect(resolvesCommonJS(rootEntry, installed)).toBe(true)
			expect(declaresCommonJS(rootEntry, installed)).toBe(true)
			expect(collectExportTargets(rootEntry)).toStrictEqual([
				'./dist/esm/index.d.mts',
				'./dist/esm/index.mjs',
				'./dist/cjs/index.d.cts',
				'./dist/cjs/index.cjs',
			])
			expect(readDeclaration(rootEntry, installed)).toStrictEqual({
				module: './dist/esm/index.d.mts',
				commonjs: './dist/cjs/index.d.cts',
				browser: './dist/esm/index.d.mts',
			})
		} finally {
			scratch.destroy()
		}
	})

	it('drives isolated consumer typechecks, runtime exports, surface checks, and browser bundles', async () => {
		const scratch = createScratch({ prefix: 'orkestrel-consumer-' })
		try {
			const consumer = join(scratch.path, 'consumer')
			const installed = join(consumer, 'node_modules', '@fixture', 'demo')
			writeFile(join(consumer, 'package.json'), JSON.stringify({ type: 'module' }))
			writeFile(join(consumer, ESM_DRIVER), ESM_DRIVER_SOURCE)
			writeFile(
				join(installed, 'package.json'),
				JSON.stringify({
					name: '@fixture/demo',
					type: 'module',
					exports: {
						'.': {
							import: { types: './index.d.mts', default: './index.mjs' },
						},
						'./broken': {
							require: './broken.cjs',
						},
					},
				}),
			)
			writeFile(join(installed, 'index.mjs'), 'export const alpha = 1\n')
			writeFile(join(installed, 'index.d.mts'), 'export declare const alpha: number\n')
			writeFile(join(installed, 'broken.cjs'), 'exports.bad = 1\n')

			const mainEntry = {
				subpath: '.',
				specifier: '@fixture/demo',
				mapping: { import: { types: './index.d.mts', default: './index.mjs' } },
				declaration: { module: true, commonjs: false, browser: false },
				browser: false,
				module: true,
				commonjs: false,
				required: false,
			}
			const brokenEntry = {
				subpath: './broken',
				specifier: '@fixture/demo/broken',
				mapping: { require: './broken.cjs' },
				declaration: { module: false, commonjs: false, browser: false },
				browser: false,
				module: false,
				commonjs: false,
				required: true,
			}
			const stage = {
				consumer,
				installed,
				archives: ['fixture-demo.tgz'],
				entries: [mainEntry],
				subpaths: ['.', './broken'],
				undeclared: [],
				excluded: [],
				targets: ['./index.mjs', './index.d.mts'],
			}

			expect(selectEntries([mainEntry], RUNTIME_CONDITIONS.module)).toStrictEqual([mainEntry])
			expect(selectDrivers(mainEntry, 'module').length).toBeGreaterThan(0)
			expect(selectUntypable([mainEntry, brokenEntry], installed)).toStrictEqual([brokenEntry])

			writeConsumerProbe(stage, 'good.ts', ['@fixture/demo'])
			const goodProject = writeProject(stage, 'good', BROWSER_DRIVER, ['./good.ts'])
			expect(checkProject(stage, goodProject)).toStrictEqual([])

			writeConsumerProbe(stage, 'absent.ts', [`@fixture/demo${ABSENT_SUBPATH}`])
			const absentProject = writeProject(stage, 'absent', BROWSER_DRIVER, ['./absent.ts'])
			expect(checkProject(stage, absentProject).length).toBeGreaterThan(0)

			expect(driveRuntime(stage, '@fixture/demo', ESM_DRIVER)).toStrictEqual(['alpha'])
			expect(
				checkSurface(stage, {
					entry: mainEntry,
					extension: 'ts',
					published: ['alpha'],
					driver: BROWSER_DRIVER,
				}),
			).toStrictEqual([])
			expect(
				checkSurface(stage, {
					entry: mainEntry,
					extension: 'ts',
					published: ['beta'],
					driver: BROWSER_DRIVER,
				}).length,
			).toBeGreaterThan(0)
			expect(checkDistributionResolutions(stage, RESOLUTIONS, FORMATS)).toStrictEqual({
				reported: [],
				silent: [],
			})

			const bundle = await bundleEntry(stage, mainEntry)
			expect(existsSync(join(bundle, 'index.html'))).toBe(true)
			expect(describeBrowser({})).toBe('the Chromium Playwright installed for itself')
			expect(describeBrowser({ launchOptions: { channel: 'chrome' } })).toBe('the chrome channel')
			expect(describeBrowser({ launchOptions: { executablePath: '/bin/chrome' } })).toBe(
				'the executable at /bin/chrome',
			)
			expect(describeBrowser({ connectOptions: { wsEndpoint: 'ws://localhost:1234' } })).toBe(
				'the browser server at ws://localhost:1234',
			)

			const browser = await launchBrowser(
				resolveBrowser(resolvePinnedBrowser(), process.platform, process.env),
			)
			try {
				expect(await readBrowserExports(browser, bundle)).toStrictEqual(['alpha'])
			} finally {
				await browser.close()
			}
		} finally {
			scratch.destroy()
		}
	}, 30_000)

	it('returns defined stages without skipping from requireStage', (context) => {
		const stage = {
			consumer: '/tmp/c',
			installed: '/tmp/i',
			archives: [],
			entries: [],
			subpaths: [],
			undeclared: [],
			excluded: [],
			targets: [],
		}
		expect(requireStage(context, stage)).toBe(stage)
	})

	it('skips when requireStage receives an undefined stage', (context) => {
		expect(requireStage(context, undefined)).toBeDefined()
	})

	it(
		'stages the packed workspace through openStage and buildStage when npm answers',
		{ timeout: 60_000 },
		(context) => {
			context.skip(
				!existsSync(join(ROOT, 'dist', 'src', 'core', 'index.js')),
				'Requires built dist/src output',
			)
			const openedScratch = mkdtempSync(join(tmpdir(), 'orkestrel-open-stage-'))
			try {
				const stage = openStage(openedScratch, false)
				expect(stage === undefined || stage.entries.length > 0).toBe(true)
			} finally {
				rmSync(openedScratch, { force: true, recursive: true })
			}

			const builtScratch = mkdtempSync(join(tmpdir(), 'orkestrel-build-stage-'))
			try {
				const cache = join(builtScratch, 'cache')
				mkdirSync(cache, { recursive: true })
				context.skip(
					runNpm(PING, builtScratch, cache).status !== 0,
					'`npm ping` did not answer cleanly',
				)
				const built = buildStage(builtScratch)
				expect(built.archives).toHaveLength(1)
				expect(built.entries.length).toBeGreaterThan(0)
			} finally {
				rmSync(builtScratch, { force: true, recursive: true })
			}
		},
	)
})

describe('server and progress fixture helpers', () => {
	it('renders plugin configs and builds progress JSONL lines cleanly', () => {
		const rendered = renderPluginConfig({
			root: true,
			projects: false,
			listed: false,
			named: true,
			path: false,
		})
		expect(rendered).toContain('createProgressPlugin')
		expect(rendered).toContain("outputFile: { json: 'report.json', progress: 'progress.jsonl' }")

		const text = buildProgressText(PROGRESS_LIVE_EVENTS)
		expect(text.endsWith('\n')).toBe(true)
		expect(text.trimEnd().split('\n')).toHaveLength(PROGRESS_LIVE_EVENTS.length)
	})

	it(
		'builds a server fixture and runs Vitest fixture helpers against real configs',
		{ timeout: 60_000 },
		async ({ onTestFinished }) => {
			const scratch = await createServerFixture('setup-server-fixture-')
			const previousFixtureOmit = process.env.orkestrel_fixture_omit
			onTestFinished(() => {
				if (previousFixtureOmit === undefined) {
					Reflect.deleteProperty(process.env, 'orkestrel_fixture_omit')
				} else {
					process.env.orkestrel_fixture_omit = previousFixtureOmit
				}
				scratch.destroy()
			})
			process.env.orkestrel_fixture_omit = 'inherited'
			scratch.write(
				'env.test.js',
				[
					"import { expect, it } from 'vitest'",
					"it('reads filtered environment variables', () => {",
					'\texpect(process.env.orkestrel_fixture_omit).toBeUndefined()',
					'\texpect(process.env.ORKESTREL_FIXTURE_OMIT).toBeUndefined()',
					"\texpect(process.env.ORKESTREL_FIXTURE_SET).toBe('active')",
					'})',
					'',
				].join('\n'),
			)
			const config = renderPluginConfig({
				root: true,
				projects: false,
				listed: false,
				named: true,
				path: false,
			}).replace("include: ['one.test.js']", "include: ['env.test.js']")
			const run = runVitestFixture(scratch, config, ['--reporter=dot'], {
				ORKESTREL_FIXTURE_OMIT: undefined,
				ORKESTREL_FIXTURE_SET: 'active',
			})
			expect(run.result.status).toBe(0)
			expect(run.instances).toBe(1)

			const nested = await recordProgressRun({
				reporters: ['dot', 'json'],
				named: false,
				modules: { 'ok.test.js': PASSING_CASE_SOURCE },
			})
			expect(nested.progress).toBeUndefined()
			expect(nested.report).toBeDefined()
		},
	)

	it('tracks listeners and kill calls on TestChildHandle', () => {
		const handle = new TestChildHandle(null, null, 42)
		const listener = createRecorder().handler
		expect(handle.exitCode).toBeNull()
		expect(handle.signalCode).toBeNull()
		expect(handle.pid).toBe(42)
		handle.once('exit', listener)
		expect(handle.exitListeners).toBe(1)
		handle.off('exit', listener)
		expect(handle.exitListeners).toBe(0)
		expect(handle.kill()).toBe(true)
		expect(handle.killed).toBe(1)
	})

	it('provides matrix fixture paths, spoken rules, and a real logical reason engine', async () => {
		expect(existsSync(MATRIX_FIXTURES_DIRECTORY)).toBe(true)
		expect(Object.keys(MATRIX_SPOKEN_RULES).sort()).toStrictEqual([
			'journal',
			'portfolio',
			'progress',
			'row',
			'storage',
		])
		expect(PROGRESS_DESTINATIONS).toStrictEqual(['absent', 'primary', 'duplicate'])
		expect(PROGRESS_REPORTER_PHASES).toStrictEqual(['idle', 'suppressed', 'active'])
		expect(PROGRESS_REPORTER_EVENTS).toStrictEqual(['open', 'queue', 'report'])
		expect(buildProgressReporterGuards()).toStrictEqual([
			{ surface: 'reporter', destination: 'absent' },
			{ surface: 'reporter', destination: 'primary' },
			{ surface: 'reporter', destination: 'duplicate' },
		])
		const engine = createMatrixReasonEngine()
		const journal = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'journal')
		expect(engine.validate(buildMatrixDefinition(journal, 'ruled')).valid).toBe(true)
	})

	it(
		'collects live ProgressReporter lifecycle, progress semantics, and buildMatrixRow cases',
		{ timeout: 60_000 },
		async () => {
			const reporterCases = await collectProgressReporterCases()
			expect(reporterCases).toHaveLength(15)
			const semanticsCases = collectProgressSemanticsCases()
			expect(semanticsCases).toHaveLength(14)
			const rowCases = collectMatrixRowCases()
			expect(rowCases).toHaveLength(1_152)
		},
	)

	it('exports frozen TLA-ts case descriptors covering core concurrency protocols', () => {
		expect(Object.isFrozen(TLA_CASES)).toBe(true)
		expect(TLA_CASES).toHaveLength(3)
		expect(
			TLA_CASES.every(
				(entry) =>
					Object.isFrozen(entry) &&
					entry.subjects.length > 0 &&
					entry.invariants.length > 0 &&
					entry.controls.length > 0 &&
					entry.states > 0,
			),
		).toBe(true)
	})
})
