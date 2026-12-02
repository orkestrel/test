import type { VitestPluginContext } from 'vitest/node'
import type { ProgressPluginInterface, ProgressReporterOptions } from './types.js'
import { installProgressConsole, matchesProgressReporter } from './helpers.js'
import { ProgressReporter } from './reporters/ProgressReporter.js'

/**
 * Creates a Vitest plugin that replaces the default reporter with `ProgressReporter`, or appends it
 * when explicit `--reporter` flags are passed beside a progress file destination.
 *
 * @param options - Optional reporter, stream, display mode, heartbeat, slow-threshold, and file settings.
 * @returns A Vitest plugin configuring `ProgressReporter` during `configureVitest`.
 *
 * @remarks Mount the value in the root `plugins` of a configuration. Vitest calls its hook once per
 * project that carries it, and the hook makes no change while `vitest.config.reporters` already
 * holds a `ProgressReporter` from any copy of this package, read by its `PROGRESS_BRAND` brand.
 *
 * When `'default'` is present in `vitest.config.reporters`, it is replaced in place with
 * `new ProgressReporter(options)`. When explicit `--reporter` flags replaced `'default'`, those
 * explicit reporters remain intact, and when `options.file`, `outputFile.progress`, or
 * `ORKESTREL_PROGRESS_FILE` names a progress file, `ProgressReporter` is appended with `mode`
 * defaulting to `'auto'` for a JSON file-output run or `'silent'` alongside another terminal reporter.
 *
 * @example
 * ```ts
 * import { defineConfig } from 'vitest/config'
 * import { createProgressPlugin } from '@orkestrel/test/server'
 *
 * export default defineConfig({
 * 	plugins: [createProgressPlugin()],
 * 	test: { projects: [() => ({ test: { name: 'unit' } })] },
 * })
 * // npx vitest run --reporter=dot --outputFile.progress=tmp/runs/progress.jsonl
 * ```
 */
export function createProgressPlugin(options?: ProgressReporterOptions): ProgressPluginInterface {
	return {
		name: 'orkestrel:progress',
		configureVitest({ vitest }: VitestPluginContext): void {
			installProgressConsole(vitest.config)
			if (vitest.config.reporters.some((entry) => matchesProgressReporter(entry))) return
			const defaultIndex = vitest.config.reporters.findIndex(
				(entry) => Array.isArray(entry) && entry[0] === 'default',
			)
			if (defaultIndex >= 0) {
				vitest.config.reporters.splice(defaultIndex, 1, new ProgressReporter(options))
				return
			}
			const output = vitest.config.outputFile
			const environment = options?.environment ?? process.env
			const progressFile =
				options?.file ??
				(typeof output === 'object' ? output.progress : undefined) ??
				environment.ORKESTREL_PROGRESS_FILE
			if (progressFile === undefined || progressFile === '') return
			const hasJson = vitest.config.reporters.some(
				(entry) => Array.isArray(entry) && entry[0] === 'json',
			)
			const hasTerminal = vitest.config.reporters.some((entry) => {
				const name = Array.isArray(entry) ? entry[0] : undefined
				return (
					name === 'dot' ||
					name === 'verbose' ||
					name === 'tree' ||
					name === 'minimal' ||
					name === 'agent' ||
					name === 'tap' ||
					name === 'tap-flat' ||
					name === 'junit'
				)
			})
			const hasJsonFileReporter =
				hasJson && !hasTerminal && typeof output === 'object' && typeof output.json === 'string'
			vitest.config.reporters.push(
				new ProgressReporter({
					...options,
					mode: options?.mode ?? (hasJsonFileReporter ? 'auto' : 'silent'),
				}),
			)
		},
	}
}
