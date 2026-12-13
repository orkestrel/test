import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { extractProgressEvents, readProgress } from '@src/server'
import {
	CAPTURE_FLAGS,
	createCleanAgentEnvironment,
	createServerFixture,
	readOutput,
	renderPluginConfig,
	runVitestFixture,
} from '../../setupServer.js'

describe('createProgressPlugin teeing', { timeout: 30_000 }, () => {
	it('tees identical NDJSON output beside ORKESTREL_PROGRESS_FILE under capture flags', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('plugin-tee-')
		onTestFinished(() => scratch.destroy())
		const teePath = join(scratch.path, 'env', 'tee.jsonl')
		const run = runVitestFixture(
			scratch,
			renderPluginConfig({ root: true, projects: false, listed: false, named: true, path: false }),
			CAPTURE_FLAGS,
			{ ORKESTREL_PROGRESS_FILE: teePath },
		)
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(1)
		expect(run.progress).toBeDefined()
		const secondaryText = scratch.read(teePath)
		expect(secondaryText).toBe(run.progress)
		const events = extractProgressEvents(secondaryText ?? '')
		expect([events.at(0)?.event, events.at(-1)?.event]).toStrictEqual(['init', 'end'])
		expect(events.filter((entry) => entry.event === 'init')).toHaveLength(1)
		expect(events.filter((entry) => entry.event === 'end')).toHaveLength(1)
		expect(readProgress(teePath)).toEqual(readProgress(join(scratch.path, 'progress.jsonl')))
		expect(JSON.parse(run.report ?? 'null')).toMatchObject({
			success: true,
			numTotalTests: 2,
			numPassedTests: 2,
		})
	})

	it('deduplicates plugin capture output when outputFile.progress and ORKESTREL_PROGRESS_FILE target one file', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('plugin-dedup-')
		onTestFinished(() => scratch.destroy())
		const run = runVitestFixture(
			scratch,
			renderPluginConfig({ root: true, projects: false, listed: false, named: true, path: false }),
			CAPTURE_FLAGS,
			{ ORKESTREL_PROGRESS_FILE: './sub/../progress.jsonl' },
		)
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(1)
		expect(run.progress).toBeDefined()
		const events = extractProgressEvents(run.progress ?? '')
		expect([events.at(0)?.event, events.at(-1)?.event]).toStrictEqual(['init', 'end'])
		expect(events.filter((entry) => entry.event === 'init')).toHaveLength(1)
		expect(events.filter((entry) => entry.event === 'end')).toHaveLength(1)
		expect(JSON.parse(run.report ?? 'null')).toMatchObject({
			success: true,
			numTotalTests: 2,
			numPassedTests: 2,
		})
	})
})

// Each case builds the server entry and spawns a Vitest process, which costs about half a second
// alone and more under a full suite.
describe('the progress plugin in a spawned Vitest run', { timeout: 30_000 }, () => {
	it('keeps the progress reporter from createProgressPlugin under command-line reporter flags', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('pin-')
		onTestFinished(() => scratch.destroy())
		const run = runVitestFixture(
			scratch,
			renderPluginConfig({ root: true, projects: false, listed: false, named: false, path: false }),
			CAPTURE_FLAGS,
		)
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(1)
		expect(JSON.parse(run.report ?? 'null')).toMatchObject({
			success: true,
			numTotalTests: 2,
			numPassedTests: 2,
		})
		const events = extractProgressEvents(run.progress ?? '').map((event) => event.event)
		expect([events.at(0), events.at(-1)]).toStrictEqual(['init', 'end'])
		expect(events.filter((event) => event === 'init')).toStrictEqual(['init'])
		expect(
			readProgress(join(scratch.path, 'progress.jsonl')).map((progress) => ({
				state: progress.state,
				done: progress.done,
				planned: progress.planned,
				projects: progress.projects.map((project) => project.name),
			})),
		).toStrictEqual([{ state: 'passed', done: 2, planned: 2, projects: ['alpha', 'beta'] }])
	})

	it.for(['ORKESTREL_PROGRESS_FILE', 'orkestrel_progress_file'])(
		'keeps the outer %s variable from the spawned run',
		async (name, { onTestFinished }) => {
			const scratch = await createServerFixture('outer-')
			const outer = join(scratch.path, 'outer.progress.jsonl')
			const previous = process.env[name]
			onTestFinished(() => {
				if (previous === undefined) Reflect.deleteProperty(process.env, name)
				else process.env[name] = previous
				scratch.destroy()
			})
			process.env[name] = outer
			const run = runVitestFixture(
				scratch,
				renderPluginConfig({
					root: true,
					projects: false,
					listed: false,
					named: false,
					path: false,
				}),
				CAPTURE_FLAGS.filter((flag) => !flag.startsWith('--outputFile.progress=')),
			)
			expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
			expect(run.instances).toBe(0)
			expect(run.progress).toBeUndefined()
			expect(existsSync(outer)).toBe(false)
		},
	)

	it('writes no progress file under the same flags from a listed reporter and no plugin', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('listed-')
		onTestFinished(() => scratch.destroy())
		const run = runVitestFixture(
			scratch,
			renderPluginConfig({ root: false, projects: false, listed: true, named: false, path: false }),
			CAPTURE_FLAGS,
		)
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(0)
		expect(JSON.parse(run.report ?? 'null')).toMatchObject({ success: true, numPassedTests: 2 })
		expect(run.progress).toBeUndefined()
	})

	it('exits 0 and writes no progress file from the plugin when no progress file is named', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('unnamed-')
		onTestFinished(() => scratch.destroy())
		const run = runVitestFixture(
			scratch,
			renderPluginConfig({ root: true, projects: false, listed: false, named: false, path: false }),
			CAPTURE_FLAGS.filter((flag) => !flag.startsWith('--outputFile.progress=')),
		)
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(0)
		expect(JSON.parse(run.report ?? 'null')).toMatchObject({ success: true, numPassedTests: 2 })
		expect(run.progress).toBeUndefined()
	})

	it('adds its reporter when only the configuration names the progress file', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('configured-')
		onTestFinished(() => scratch.destroy())
		const run = runVitestFixture(
			scratch,
			renderPluginConfig({ root: true, projects: false, listed: false, named: true, path: false }),
			CAPTURE_FLAGS.filter((flag) => !flag.startsWith('--outputFile.')),
		)
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(1)
		expect(JSON.parse(run.report ?? 'null')).toMatchObject({ success: true, numPassedTests: 2 })
		const events = extractProgressEvents(run.progress ?? '').map((event) => event.event)
		expect([events.at(0), events.at(-1)]).toStrictEqual(['init', 'end'])
	})

	it('holds one reporter from a listed reporter and the plugin under no reporter flag', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('both-')
		onTestFinished(() => scratch.destroy())
		const run = runVitestFixture(
			scratch,
			renderPluginConfig({ root: true, projects: false, listed: true, named: false, path: false }),
			['--outputFile.progress=progress.jsonl'],
		)
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(1)
		const events = extractProgressEvents(run.progress ?? '').map((event) => event.event)
		expect(events.filter((event) => event === 'init' || event === 'end')).toStrictEqual([
			'init',
			'end',
		])
	})

	it('writes exactly one init line from the plugin on the root and on each project', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('mounted-')
		onTestFinished(() => scratch.destroy())
		const run = runVitestFixture(
			scratch,
			renderPluginConfig({ root: true, projects: true, listed: false, named: false, path: false }),
			CAPTURE_FLAGS,
		)
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(1)
		const events = extractProgressEvents(run.progress ?? '').map((event) => event.event)
		expect(events.filter((event) => event === 'init' || event === 'end')).toStrictEqual([
			'init',
			'end',
		])
	})

	it('holds one reporter when the configuration imports the entry by file path', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('path-')
		onTestFinished(() => scratch.destroy())
		const run = runVitestFixture(
			scratch,
			renderPluginConfig({ root: true, projects: true, listed: false, named: false, path: true }),
			CAPTURE_FLAGS,
		)
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(1)
		const events = extractProgressEvents(run.progress ?? '').map((event) => event.event)
		expect(events.filter((event) => event === 'init' || event === 'end')).toStrictEqual([
			'init',
			'end',
		])
		expect(
			readProgress(join(scratch.path, 'progress.jsonl')).map((progress) => [
				progress.state,
				progress.done,
				progress.planned,
			]),
		).toStrictEqual([['passed', 2, 2]])
	})

	it('replaces the default reporter on a default run without requiring outputFile.progress', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('default-run-')
		onTestFinished(() => scratch.destroy())
		const run = runVitestFixture(
			scratch,
			renderPluginConfig({ root: true, projects: false, listed: false, named: false, path: false }),
			[],
			createCleanAgentEnvironment(),
		)
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(1)
		expect(run.progress).toBeUndefined()
		expect(run.result.stderr).toContain('PASSED 2/2 (2 passed, 0 failed, 0 skipped)')
	})

	it.for([
		{ label: 'AI_AGENT', environment: createCleanAgentEnvironment({ AI_AGENT: '1' }) },
		{ label: 'CLAUDECODE', environment: createCleanAgentEnvironment({ CLAUDECODE: '1' }) },
	])(
		'replaces Vitest minimal default under $label without requiring outputFile.progress',
		async ({ environment }, { onTestFinished }) => {
			const scratch = await createServerFixture('agent-default-run-')
			onTestFinished(() => scratch.destroy())
			const run = runVitestFixture(
				scratch,
				renderPluginConfig({
					root: true,
					projects: false,
					listed: false,
					named: false,
					path: false,
				}),
				[],
				environment,
			)
			expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
			expect(run.instances).toBe(1)
			expect(run.progress).toBeUndefined()
			expect(run.result.stderr).toContain('PASSED 2/2 (2 passed, 0 failed, 0 skipped)')
		},
	)

	it('preserves explicit --reporter=minimal without outputFile.progress and adds silent ProgressReporter beside outputFile.progress', async ({
		onTestFinished,
	}) => {
		const bareScratch = await createServerFixture('explicit-minimal-bare-')
		onTestFinished(() => bareScratch.destroy())
		const bareRun = runVitestFixture(
			bareScratch,
			renderPluginConfig({ root: true, projects: false, listed: false, named: false, path: false }),
			['--reporter=minimal'],
			createCleanAgentEnvironment(),
		)
		expect([bareRun.result.status, readOutput(bareRun.result)]).toStrictEqual([
			0,
			expect.any(String),
		])
		expect(bareRun.instances).toBe(0)
		expect(bareRun.progress).toBeUndefined()
		expect(bareRun.result.stderr).not.toContain('PASSED 2/2')

		const fileScratch = await createServerFixture('explicit-minimal-file-')
		onTestFinished(() => fileScratch.destroy())
		const fileRun = runVitestFixture(
			fileScratch,
			renderPluginConfig({ root: true, projects: false, listed: false, named: false, path: false }),
			['--reporter=minimal', '--outputFile.progress=progress.jsonl'],
			createCleanAgentEnvironment(),
		)
		expect([fileRun.result.status, readOutput(fileRun.result)]).toStrictEqual([
			0,
			expect.any(String),
		])
		expect(fileRun.instances).toBe(1)
		expect(extractProgressEvents(fileRun.progress ?? '').at(-1)).toMatchObject({ event: 'end' })
		expect(fileRun.result.stderr).not.toContain('PASSED 2/2')
	})

	it('narrates to stderr beside explicit --reporter=json when outputFile.json and outputFile.progress are set', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('json-run-')
		onTestFinished(() => scratch.destroy())
		const run = runVitestFixture(
			scratch,
			renderPluginConfig({ root: true, projects: false, listed: false, named: false, path: false }),
			['--reporter=json', '--outputFile.json=report.json', '--outputFile.progress=progress.jsonl'],
		)
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(1)
		expect(JSON.parse(run.report ?? 'null')).toMatchObject({ success: true, numPassedTests: 2 })
		expect(extractProgressEvents(run.progress ?? '').at(-1)).toMatchObject({ event: 'end' })
		expect(run.result.stderr).toContain('PASSED 2/2 (2 passed, 0 failed, 0 skipped)')
	})

	it('runs silently alongside explicit --reporter=verbose when outputFile.progress is set', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('verbose-run-')
		onTestFinished(() => scratch.destroy())
		const run = runVitestFixture(
			scratch,
			renderPluginConfig({ root: true, projects: false, listed: false, named: false, path: false }),
			['--reporter=verbose', '--outputFile.progress=progress.jsonl'],
		)
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(1)
		expect(extractProgressEvents(run.progress ?? '').at(-1)).toMatchObject({ event: 'end' })
		expect(run.result.stderr).not.toContain('PASSED 2/2')
	})

	it('suppresses trace frames under --reporter=dot even when no outputFile.progress is named', async ({
		onTestFinished,
	}) => {
		const scratch = await createServerFixture('dot-trace-')
		onTestFinished(() => scratch.destroy())
		scratch.write(
			'trace.test.js',
			[
				"import { expect, it } from 'vitest'",
				"it('suppresses synthetic trace frames', () => {",
				`\tconsole.debug('\\u0000orkestrel:trace:' + JSON.stringify({ category: 'journey', label: 'start', time: 0 }))`,
				'\texpect(1).toBe(1)',
				'})',
				"it('prints ordinary console output', () => {",
				"\tconsole.log('ordinary dot line')",
				'\texpect(1).toBe(1)',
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
		}).replace("include: ['one.test.js']", "include: ['trace.test.js']")
		const run = runVitestFixture(scratch, config, ['--reporter=dot'])
		expect([run.result.status, readOutput(run.result)]).toStrictEqual([0, expect.any(String)])
		expect(run.instances).toBe(0)
		expect(run.progress).toBeUndefined()
		expect(run.result.stdout).toContain('ordinary dot line')
		expect(run.result.stdout).not.toContain('orkestrel:trace:')
	})
})
