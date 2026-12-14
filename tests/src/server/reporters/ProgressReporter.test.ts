import { describe, expect, it } from 'vitest'
import { createVitest } from 'vitest/node'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
	computeProgress,
	createProgressPlugin,
	createScratch,
	extractProgressEvents,
	filterProgressEvents,
	ProgressReporter,
	readProgress,
	renderProgress,
} from '@src/server'
import {
	createServerFixture,
	PROGRESS_BROKEN_MODULES,
	PROGRESS_MODULES,
	PROGRESS_PENDING_MODULES,
	recordProgressRun,
	renderPluginConfig,
	runVitestFixture,
} from '../../../setupServer.js'

describe('ProgressReporter', () => {
	it('writes one stamped line per run event, from init to end', { timeout: 60_000 }, async () => {
		const { progress } = await recordProgressRun({
			reporters: [new ProgressReporter({ mode: 'silent' })],
		})
		const events = extractProgressEvents(progress ?? '')
		expect(events.at(0)).toMatchObject({ event: 'init', version: 2, bail: 0 })
		expect(events.at(-1)).toMatchObject({ event: 'end', reason: 'failed', unhandled: [] })
		expect(events.every((event) => event.pid === process.pid && event.time >= 0)).toBe(true)
		expect(filterProgressEvents(events, 'start').at(0)?.specifications).toEqual(
			expect.arrayContaining([
				{ project: '', module: 'fails.test.js' },
				{ project: '', module: 'waits.test.js' },
			]),
		)
		const planned = Object.fromEntries(
			filterProgressEvents(events, 'collected').map((entry) => [entry.module, entry.planned]),
		)
		expect(planned).toEqual({ 'fails.test.js': 1, 'waits.test.js': 4 })
		const lines = (PROGRESS_MODULES['fails.test.js'] ?? '').split('\n')
		const row = lines.findIndex((line) => line.includes('new Error('))
		const column = (lines[row] ?? '').indexOf('new Error(') + 1
		const failed = filterProgressEvents(events, 'case').find((entry) => entry.state === 'failed')
		expect(failed).toMatchObject({
			module: 'fails.test.js',
			name: 'fails first',
			errors: [
				{ message: 'Error: planted failure', location: `fails.test.js:${row + 1}:${column}` },
			],
		})
		expect(failed?.duration).toBeGreaterThanOrEqual(0)
		expect(failed?.start).toBeGreaterThan(0)
		expect(
			filterProgressEvents(events, 'case')
				.map((entry) => entry.state)
				.sort(),
		).toEqual(['failed', 'passed', 'passed', 'passed', 'passed'])
		expect(
			filterProgressEvents(events, 'module')
				.map((entry) => entry.state)
				.sort(),
		).toEqual(['failed', 'passed'])
		expect(filterProgressEvents(events, 'ready')).toHaveLength(5)
		expect(filterProgressEvents(events, 'end').at(0)?.overhead).toBeGreaterThan(0)
	})

	it('writes a cancel line when bail cancels the run', { timeout: 60_000 }, async () => {
		const { progress } = await recordProgressRun({ reporters: [new ProgressReporter()], bail: 1 })
		const events = extractProgressEvents(progress ?? '')
		expect(filterProgressEvents(events, 'cancel').at(0)).toMatchObject({ reason: 'test-failure' })
		expect(filterProgressEvents(events, 'end').at(0)?.reason).toBe('interrupted')
	})

	it('writes nothing for a case a name filter removed', { timeout: 60_000 }, async () => {
		const { progress } = await recordProgressRun({
			reporters: [new ProgressReporter()],
			pattern: 'kept by the filter',
		})
		const events = extractProgressEvents(progress ?? '')
		expect(
			filterProgressEvents(events, 'collected').reduce((total, entry) => total + entry.planned, 0),
		).toBe(1)
		expect(filterProgressEvents(events, 'ready').map((entry) => entry.name)).toEqual([
			'kept by the filter',
		])
		expect(filterProgressEvents(events, 'case').map((entry) => entry.name)).toEqual([
			'kept by the filter',
		])
	})

	it('writes exactly one case line for each planned case', { timeout: 60_000 }, async () => {
		const { progress } = await recordProgressRun({ reporters: [new ProgressReporter()], bail: 1 })
		const events = extractProgressEvents(progress ?? '')
		const cases = filterProgressEvents(events, 'case')
		const ids = cases.map((entry) => entry.id)
		// A run the bail cut nothing off in would pass the rest unread.
		expect(cases.some((entry) => entry.state === 'skipped')).toBe(true)
		expect(ids).toHaveLength(new Set(ids).size)
		expect(ids).toHaveLength(
			filterProgressEvents(events, 'collected').reduce((total, entry) => total + entry.planned, 0),
		)
	})

	it(
		'writes its file beside the dot and JSON reporters under the arguments capture passes',
		{ timeout: 60_000 },
		async () => {
			const { progress, report } = await recordProgressRun({
				reporters: ['dot', 'json', new ProgressReporter()],
				bail: 1,
				loader: true,
			})
			expect(JSON.parse(report ?? '')).toMatchObject({ numFailedTests: 1 })
			expect(extractProgressEvents(progress ?? '').at(-1)).toMatchObject({ event: 'end' })
		},
	)

	it(
		'reads the cases a bail cuts off as the JSON report does, skipped ones in the done count',
		{ timeout: 60_000 },
		async () => {
			const { progress, report } = await recordProgressRun({
				reporters: ['json', new ProgressReporter()],
				bail: 1,
				modules: PROGRESS_PENDING_MODULES,
			})
			// Vitest's own report reads the cases left in the module running `runs long` at the cancel as
			// skipped, and the case left in the module running nothing as pending.
			expect(JSON.parse(report ?? '')).toMatchObject({
				numTotalTests: 6,
				numPassedTests: 0,
				numFailedTests: 1,
				testResults: expect.arrayContaining([
					expect.objectContaining({
						assertionResults: expect.arrayContaining([
							expect.objectContaining({ title: 'fails first', status: 'failed' }),
							expect.objectContaining({ title: 'follows the failure', status: 'pending' }),
						]),
					}),
					expect.objectContaining({
						assertionResults: [
							expect.objectContaining({ title: 'runs long', status: 'skipped' }),
							expect.objectContaining({ title: 'follows', status: 'skipped' }),
							expect.objectContaining({ title: 'trails', status: 'skipped' }),
							expect.objectContaining({ title: 'kept by the filter', status: 'skipped' }),
						],
					}),
				]),
			})
			const events = extractProgressEvents(progress ?? '')
			expect(
				Object.fromEntries(
					filterProgressEvents(events, 'case').map((entry) => [entry.name, entry.state]),
				),
			).toEqual({
				'fails first': 'failed',
				'follows the failure': 'pending',
				'waits > runs long': 'skipped',
				'waits > follows': 'skipped',
				'waits > trails': 'skipped',
				'kept by the filter': 'skipped',
			})
			const [run] = computeProgress(events, Date.now())
			expect(run).toMatchObject({ state: 'interrupted', done: 5, planned: 6 })
			expect(run?.projects).toEqual([
				expect.objectContaining({
					done: 5,
					planned: 6,
					passed: 0,
					failed: 1,
					skipped: 4,
					pending: 1,
				}),
			])
			expect(renderProgress(run === undefined ? [] : [run])).toContain(
				'5/6  passed 0 failed 1 skipped 4 pending 1',
			)
		},
	)

	it(
		'writes one run when a second instance shares the Vitest that runs it',
		{ timeout: 60_000 },
		async () => {
			const { progress, report } = await recordProgressRun({
				reporters: ['json', new ProgressReporter(), new ProgressReporter()],
			})
			expect(JSON.parse(report ?? '')).toMatchObject({ numTotalTests: 5 })
			const events = extractProgressEvents(progress ?? '')
			expect(filterProgressEvents(events, 'init')).toHaveLength(1)
			expect(filterProgressEvents(events, 'end')).toHaveLength(1)
			expect(computeProgress(events, Date.now())).toEqual([
				expect.objectContaining({ state: 'failed', done: 5, planned: 5 }),
			])
		},
	)

	it('reads a module that fails to import as the first failure', { timeout: 60_000 }, async () => {
		const { progress } = await recordProgressRun({
			reporters: [new ProgressReporter()],
			modules: PROGRESS_BROKEN_MODULES,
		})
		const events = extractProgressEvents(progress ?? '')
		const [run] = computeProgress(events, Date.now())
		expect(run?.projects[0]?.failed).toBe(2)
		const brokenModule = filterProgressEvents(events, 'module').find(
			(entry) => entry.module === 'broken.test.js',
		)
		expect(brokenModule?.errors).toBeUndefined()
		expect(run?.failures.at(0)).toMatchObject({
			module: 'broken.test.js',
			relation: 'first',
			error: { message: 'Error: broken import' },
		})
		expect(run?.failures.at(0)?.name).toBeUndefined()
		expect(run?.failures.at(1)).toMatchObject({
			module: 'fails.test.js',
			name: 'fails after the broken import',
			relation: 'later',
		})
	})

	it(
		'reads the case that bails after a broken import as a cause, never AFTER-BAIL',
		{ timeout: 60_000 },
		async () => {
			const { progress } = await recordProgressRun({
				reporters: [new ProgressReporter()],
				modules: PROGRESS_BROKEN_MODULES,
				bail: 1,
			})
			const [run] = computeProgress(extractProgressEvents(progress ?? ''), Date.now())
			expect(run?.cancel?.reason).toBe('test-failure')
			expect(run?.failures.map((failure) => [failure.module, failure.relation])).toEqual([
				['broken.test.js', 'first'],
				['fails.test.js', 'later'],
			])
		},
	)

	it(
		'narrates to its stream without an outputFile.progress path and records annotations and hooks',
		{
			timeout: 60_000,
		},
		async () => {
			const chunks: string[] = []
			const { progress } = await recordProgressRun({
				reporters: [
					new ProgressReporter({
						mode: 'line',
						heartbeat: 0,
						stream: { write: (chunk) => chunks.push(chunk) > 0 },
					}),
				],
				named: false,
			})
			expect(progress).toBeUndefined()
			const output = chunks.join('')
			expect(output).toContain('collected 5 cases across 1 project')
			expect(output).toContain('FIRST ')
			expect(output).toContain('Error: planted failure')
			expect(output).toContain('FAILED 5/5 (4 passed, 1 failed, 0 skipped)')
		},
	)

	it(
		'intercepts trace frames, annotations, and beforeAll hooks into NDJSON span events',
		{
			timeout: 60_000,
		},
		async () => {
			const chunks: string[] = []
			const { progress } = await recordProgressRun({
				reporters: [
					new ProgressReporter({
						mode: 'line',
						heartbeat: 0,
						console: true,
						stream: { write: (chunk) => chunks.push(chunk) > 0 },
					}),
				],
				modules: {
					'traced.test.js': [
						"import { beforeAll, expect, it } from 'vitest'",
						'beforeAll(() => {})',
						"it('records spans and console output', ({ annotate }) => {",
						"\tannotate('detail-note', 'custom-tag')",
						`\tconsole.debug('\\u0000orkestrel:trace:' + JSON.stringify({ category: 'journey', label: 'click', phase: 'form', step: 'click Submit', detail: 'ok', time: 5 }))`,
						"\tconsole.log('ordinary diagnostic line')",
						'\texpect(1).toBe(1)',
						'})',
						'',
					].join('\n'),
				},
			})
			const events = extractProgressEvents(progress ?? '')
			expect(filterProgressEvents(events, 'span')).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ category: 'harness', label: 'beforeAll', phase: 'start' }),
					expect.objectContaining({ category: 'harness', label: 'beforeAll', phase: 'end' }),
					expect.objectContaining({
						category: 'annotation',
						label: 'custom-tag',
						detail: 'detail-note',
					}),
					expect.objectContaining({
						category: 'journey',
						label: 'click',
						phase: 'form',
						step: 'click Submit',
						detail: 'ok',
					}),
				]),
			)
			const consoleEvents = filterProgressEvents(events, 'console')
			expect(consoleEvents.some((entry) => entry.text.includes('ordinary diagnostic line'))).toBe(
				true,
			)
			expect(consoleEvents.some((entry) => entry.text.includes('orkestrel:trace:'))).toBe(false)
		},
	)

	it(
		'consults existing onConsoleLog handlers after stripping trace lines from mixed logs',
		{
			timeout: 60_000,
		},
		async () => {
			const seen: string[] = []
			const { progress } = await recordProgressRun({
				reporters: [new ProgressReporter({ mode: 'silent', console: true })],
				onConsoleLog: (log) => {
					seen.push(log)
					return !log.includes('blocked-output')
				},
				modules: {
					'filtered.test.js': [
						"import { expect, it } from 'vitest'",
						"it('filters blocked mixed console output', () => {",
						`\tconsole.log('kept-first\\n\\u0000orkestrel:trace:' + JSON.stringify({ category: 'journey', label: 'click', time: 1 }) + '\\nblocked-output')`,
						'\texpect(1).toBe(1)',
						'})',
						"it('allows non-blocked console output', () => {",
						"\tconsole.log('kept-second')",
						'\texpect(1).toBe(1)',
						'})',
						'',
					].join('\n'),
				},
			})
			expect(seen).toStrictEqual(['kept-first\nblocked-output', 'kept-second'])
			const events = extractProgressEvents(progress ?? '')
			const consoleTexts = filterProgressEvents(events, 'console').map((entry) => entry.text)
			expect(consoleTexts).toContain('kept-second')
			expect(consoleTexts.some((entry) => entry.includes('blocked-output'))).toBe(false)
			expect(filterProgressEvents(events, 'span')).toEqual(
				expect.arrayContaining([expect.objectContaining({ category: 'journey', label: 'click' })]),
			)
		},
	)

	it(
		'delivers browser journal trace spans to ProgressReporter without invoking wrapped console.debug handlers',
		{
			timeout: 60_000,
		},
		async () => {
			const { progress } = await recordProgressRun({
				browser: true,
				reporters: [new ProgressReporter({ mode: 'silent' })],
				modules: {
					'journal-browser.test.js': [
						"import { createJournal } from '@orkestrel/test/browser'",
						"import { expect, it } from 'vitest'",
						"it('delivers trace spans mid-test while bypassing caller console.debug wrapper', () => {",
						'\tconst seen = []',
						'\tconst originalDebug = console.debug',
						'\tconsole.debug = (...args) => {',
						'\t\tseen.push(args)',
						'\t\toriginalDebug(...args)',
						'\t}',
						'\ttry {',
						'\t\tconst journal = createJournal()',
						'\t\tjournal.start()',
						"\t\tconsole.debug('user-debug')",
						"\t\tjournal.phase('checkout')",
						"\t\tjournal.record('click', 'Pay', 'Submitted')",
						'\t\tjournal.stop()',
						"\t\texpect(seen).toStrictEqual([['user-debug']])",
						"\t\texpect(journal.output).toStrictEqual(['debug: user-debug'])",
						'\t} finally {',
						'\t\tconsole.debug = originalDebug',
						'\t}',
						'})',
						'',
					].join('\n'),
				},
			})
			const events = extractProgressEvents(progress ?? '')
			const spans = filterProgressEvents(events, 'span')
			expect(spans).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ category: 'journey', label: 'start' }),
					expect.objectContaining({ category: 'journey', label: 'phase', phase: 'checkout' }),
					expect.objectContaining({
						category: 'journey',
						label: 'click',
						phase: 'checkout',
						step: 'click Pay',
						detail: 'Submitted',
					}),
					expect.objectContaining({ category: 'journey', label: 'stop', phase: 'checkout' }),
				]),
			)
			const lastSpanIndex = events.findLastIndex((entry) => entry.event === 'span')
			const caseIndex = events.findIndex((entry) => entry.event === 'case')
			expect(lastSpanIndex).toBeGreaterThan(-1)
			expect(caseIndex).toBeGreaterThan(lastSpanIndex)
		},
	)

	// guides/test.md → Patterns → "Read a long run while it runs". The configuration fence lists the
	// reporter beside `dot`; the read fence summarizes the file that run wrote.
	it('reads the file the guide configuration writes', { timeout: 60_000 }, async () => {
		const { progress } = await recordProgressRun({ reporters: ['dot', new ProgressReporter()] })
		const scratch = createScratch({ files: { 'progress.jsonl': progress ?? '' } })
		try {
			const runs = readProgress(join(scratch.path, 'progress.jsonl'))
			expect(runs[0]?.state).toBe('failed')
			expect(runs[0]?.failures[0]?.relation).toBe('first')
			expect(renderProgress(runs)).toContain('  FIRST ')
		} finally {
			scratch.destroy()
		}
	})

	it(
		'reports module and suite beforeAll hook failures in stderr and module events under createProgressPlugin',
		{ timeout: 60_000 },
		async ({ onTestFinished }) => {
			const scratch = await createServerFixture('hook-error-')
			onTestFinished(() => scratch.destroy())
			scratch.write(
				'module-hook.test.js',
				[
					"import { beforeAll, expect, it } from 'vitest'",
					"beforeAll(() => { throw new Error('module beforeAll boom') })",
					"it('never reaches module case', () => { expect(1).toBe(1) })",
					'',
				].join('\n'),
			)
			scratch.write(
				'suite-hook.test.js',
				[
					"import { beforeAll, describe, expect, it } from 'vitest'",
					"describe('nested suite', () => {",
					"\tbeforeAll(() => { throw new Error('suite beforeAll boom') })",
					"\tit('never reaches suite case', () => { expect(1).toBe(1) })",
					'})',
					'',
				].join('\n'),
			)
			const config = renderPluginConfig({
				root: true,
				projects: false,
				listed: false,
				named: false,
				path: false,
			})
				.replace("['alpha', 'beta']", "['alpha']")
				.replace(
					"include: ['one.test.js']",
					"include: ['module-hook.test.js', 'suite-hook.test.js']",
				)
			const run = runVitestFixture(scratch, config, ['--outputFile.progress=progress.jsonl'])
			expect(run.result.status).toBe(1)
			const events = extractProgressEvents(run.progress ?? '')
			const moduleEvent = filterProgressEvents(events, 'module').find(
				(entry) => entry.module === 'module-hook.test.js',
			)
			const suiteEvent = filterProgressEvents(events, 'module').find(
				(entry) => entry.module === 'suite-hook.test.js',
			)
			expect(moduleEvent?.errors).toEqual([
				expect.objectContaining({ message: 'Error: module beforeAll boom' }),
			])
			expect(suiteEvent?.errors).toEqual([
				expect.objectContaining({ message: 'Error: suite beforeAll boom' }),
			])
			const [parsedRun] = computeProgress(events, Date.now())
			expect(parsedRun?.projects[0]?.failed).toBe(2)
			expect(parsedRun?.failures.map((failure) => failure.error?.message)).toEqual(
				expect.arrayContaining(['Error: module beforeAll boom', 'Error: suite beforeAll boom']),
			)
			expect(run.result.stderr).toContain('Error: module beforeAll boom')
			expect(run.result.stderr).toContain('Error: suite beforeAll boom')
			expect(run.result.stderr).toContain('0 passed, 2 failed, 2 skipped')
		},
	)

	it('tees identical NDJSON lines to primary and ORKESTREL_PROGRESS_FILE in primary-first order', async () => {
		const scratch = createScratch({
			prefix: 'progress-tee-',
			files: { 'one.test.js': "it('passes', () => {})\n" },
		})
		const exit = process.exitCode
		const primary = join(scratch.path, 'primary', 'progress.jsonl')
		const secondary = join(scratch.path, 'env', 'tee.jsonl')
		try {
			const vitest = await createVitest('test', {
				root: scratch.path,
				config: false,
				watch: false,
				globals: true,
				include: ['*.test.js'],
				outputFile: { progress: 'ignored.jsonl' },
				reporters: [
					new ProgressReporter({
						file: primary,
						mode: 'silent',
						environment: { ORKESTREL_PROGRESS_FILE: secondary },
					}),
				],
			})
			try {
				await vitest.start()
			} finally {
				await vitest.close()
			}
			const primaryText = readFileSync(primary, 'utf8')
			const secondaryText = readFileSync(secondary, 'utf8')
			expect(secondaryText).toBe(primaryText)
			const primaryEvents = extractProgressEvents(primaryText)
			expect(primaryEvents.at(0)?.event).toBe('init')
			expect(primaryEvents.at(-1)?.event).toBe('end')
			expect(extractProgressEvents(secondaryText)).toEqual(primaryEvents)
			expect(readProgress(secondary)).toEqual(readProgress(primary))
		} finally {
			process.exitCode = exit
			scratch.destroy()
		}
	})

	it('tees outputFile.progress with ORKESTREL_PROGRESS_FILE when plugin options.file is empty', async () => {
		const scratch = createScratch({
			prefix: 'progress-plugin-tee-',
			files: { 'one.test.js': "it('passes', () => {})\n" },
		})
		const exit = process.exitCode
		const primary = join(scratch.path, 'output-progress.jsonl')
		const secondary = join(scratch.path, 'env-progress.jsonl')
		try {
			const vitest = await createVitest(
				'test',
				{
					root: scratch.path,
					config: false,
					watch: false,
					globals: true,
					include: ['*.test.js'],
					outputFile: { progress: 'output-progress.jsonl' },
					reporters: ['dot'],
				},
				{
					plugins: [
						createProgressPlugin({
							file: '',
							mode: 'silent',
							environment: { ORKESTREL_PROGRESS_FILE: secondary },
						}),
					],
				},
			)
			try {
				await vitest.start()
			} finally {
				await vitest.close()
			}
			const primaryText = readFileSync(primary, 'utf8')
			const secondaryText = readFileSync(secondary, 'utf8')
			expect(secondaryText).toBe(primaryText)
			expect(extractProgressEvents(primaryText).at(-1)?.event).toBe('end')
		} finally {
			process.exitCode = exit
			scratch.destroy()
		}
	})

	it('writes a single NDJSON event stream when primary and ORKESTREL_PROGRESS_FILE target one file', async () => {
		const scratch = createScratch({
			prefix: 'progress-dedup-',
			files: { 'one.test.js': "it('passes', () => {})\n" },
		})
		const exit = process.exitCode
		const destination = join(scratch.path, 'progress.jsonl')
		try {
			const vitest = await createVitest('test', {
				root: scratch.path,
				config: false,
				watch: false,
				globals: true,
				include: ['*.test.js'],
				outputFile: { progress: 'progress.jsonl' },
				reporters: [
					new ProgressReporter({
						mode: 'silent',
						environment: { ORKESTREL_PROGRESS_FILE: './sub/../progress.jsonl' },
					}),
				],
			})
			try {
				await vitest.start()
			} finally {
				await vitest.close()
			}
			const events = extractProgressEvents(readFileSync(destination, 'utf8'))
			expect(events.filter((entry) => entry.event === 'init')).toHaveLength(1)
			expect(events.filter((entry) => entry.event === 'end')).toHaveLength(1)
		} finally {
			process.exitCode = exit
			scratch.destroy()
		}
	})

	it('propagates filesystem errors without swallowing failures during init or emit', async () => {
		const scratch = createScratch({
			prefix: 'progress-error-',
			files: {
				'one.test.js': "it('passes', () => {})\n",
				'file-parent': 'occupied\n',
			},
		})
		const exit = process.exitCode
		mkdirSync(join(scratch.path, 'blocker-dir'))
		try {
			const primaryFile = join(scratch.path, 'primary.jsonl')
			const emitFailure = await createVitest('test', {
				root: scratch.path,
				config: false,
				watch: false,
				globals: true,
				include: ['*.test.js'],
				reporters: [
					new ProgressReporter({
						file: primaryFile,
						mode: 'silent',
						environment: { ORKESTREL_PROGRESS_FILE: join(scratch.path, 'blocker-dir') },
					}),
				],
			})
			try {
				await expect(emitFailure.start()).rejects.toThrow(/EPERM|EISDIR/u)
			} finally {
				await emitFailure.close()
			}
			expect(
				extractProgressEvents(readFileSync(primaryFile, 'utf8')).map((entry) => entry.event),
			).toEqual(['init'])

			const mkdirFailure = await createVitest('test', {
				root: scratch.path,
				config: false,
				watch: false,
				globals: true,
				include: ['*.test.js'],
				reporters: [
					new ProgressReporter({
						file: join(scratch.path, 'file-parent', 'progress.jsonl'),
						mode: 'silent',
						environment: {},
					}),
				],
			})
			try {
				await expect(mkdirFailure.start()).rejects.toThrow(/EEXIST|ENOTDIR/u)
			} finally {
				await mkdirFailure.close()
			}
		} finally {
			process.exitCode = exit
			scratch.destroy()
		}
	})

	it('replaces implicit Vitest minimal reporter with ProgressReporter while preserving explicit minimal and dot reporters', async () => {
		const scratch = createScratch({
			prefix: 'progress-minimal-',
			files: { 'one.test.js': "it('passes', () => {})\n" },
		})
		const exit = process.exitCode
		try {
			const implicitMinimal = await createVitest(
				'test',
				{
					root: scratch.path,
					config: false,
					watch: false,
					globals: true,
					include: ['*.test.js'],
				},
				{
					test: { reporters: ['minimal'] },
					plugins: [createProgressPlugin({ mode: 'silent', environment: {} })],
				},
			)
			try {
				expect(implicitMinimal.config.reporters.length).toBe(1)
				expect(implicitMinimal.config.reporters[0]).toBeInstanceOf(ProgressReporter)
			} finally {
				await implicitMinimal.close()
			}

			const explicitMinimalFlag = await createVitest(
				'test',
				{
					root: scratch.path,
					config: false,
					watch: false,
					globals: true,
					include: ['*.test.js'],
					reporter: 'minimal',
				},
				{ plugins: [createProgressPlugin({ mode: 'silent', environment: {} })] },
			)
			try {
				expect(explicitMinimalFlag.config.reporters.length).toBe(1)
				expect(explicitMinimalFlag.config.reporters[0]).not.toBeInstanceOf(ProgressReporter)
			} finally {
				await explicitMinimalFlag.close()
			}

			const explicitMinimalList = await createVitest(
				'test',
				{
					root: scratch.path,
					config: false,
					watch: false,
					globals: true,
					include: ['*.test.js'],
					reporters: ['minimal'],
				},
				{ plugins: [createProgressPlugin({ mode: 'silent', environment: {} })] },
			)
			try {
				expect(explicitMinimalList.config.reporters.length).toBe(1)
				expect(explicitMinimalList.config.reporters[0]).not.toBeInstanceOf(ProgressReporter)
			} finally {
				await explicitMinimalList.close()
			}

			const explicitDot = await createVitest(
				'test',
				{
					root: scratch.path,
					config: false,
					watch: false,
					globals: true,
					include: ['*.test.js'],
					reporters: ['dot'],
				},
				{ plugins: [createProgressPlugin({ mode: 'silent', environment: {} })] },
			)
			try {
				expect(explicitDot.config.reporters.length).toBe(1)
				expect(explicitDot.config.reporters[0]).not.toBeInstanceOf(ProgressReporter)
			} finally {
				await explicitDot.close()
			}
		} finally {
			process.exitCode = exit
			scratch.destroy()
		}
	})
})
