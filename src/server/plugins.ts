import type { VitestPluginContext } from 'vitest/node'
import type { ProgressPluginInterface, ProgressReporterOptions } from './types.js'
import { installProgressConsole, matchesProgressReporter, resolveProgressPaths } from './helpers.js'
import { ProgressReporter } from './reporters/ProgressReporter.js'

/**
 * Creates a Vitest plugin that replaces Vitest's default or agent-default minimal reporter with
 * `ProgressReporter`, or appends it when explicit `--reporter` flags are passed beside a progress
 * file destination.
 *
 * @param options - Optional reporter, stream, display mode, heartbeat, slow-threshold, and file settings.
 * @returns A Vitest plugin configuring `ProgressReporter` during `configureVitest`.
 *
 * @remarks Mount the value in the root `plugins` of a configuration. Vitest calls its hook once per
 * project that carries it, and the hook makes no change while `vitest.config.reporters` already
 * holds a `ProgressReporter` from any copy of this package, read by its `PROGRESS_BRAND` brand.
 *
 * When `'default'` or an implicit `'minimal'` (Vitest's agent default when neither `--reporter` nor
 * `--reporters` names `'minimal'`) is present in `vitest.config.reporters`, it is replaced in
 * place with `new ProgressReporter(options)`. Explicit `--reporter` flags (including
 * `--reporter=minimal`) remain intact, and when `options.file`, `outputFile.progress`, or
 * `ORKESTREL_PROGRESS_FILE` names at least one non-empty progress destination, `ProgressReporter`
 * is appended with `mode` defaulting to `'auto'` for a JSON file-output run or `'silent'`
 * alongside another terminal reporter.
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
			const { reporter, reporters } = vitest.config.cliOptions
			const explicitMinimal =
				reporter === 'minimal' ||
				(Array.isArray(reporter) && reporter.includes('minimal')) ||
				reporters === 'minimal' ||
				(Array.isArray(reporters) &&
					reporters.some(
						(entry) => entry === 'minimal' || (Array.isArray(entry) && entry[0] === 'minimal'),
					))
			const defaultIndex = vitest.config.reporters.findIndex(
				(entry) =>
					Array.isArray(entry) &&
					(entry[0] === 'default' || (!explicitMinimal && entry[0] === 'minimal')),
			)
			if (defaultIndex >= 0) {
				vitest.config.reporters.splice(defaultIndex, 1, new ProgressReporter(options))
				return
			}
			const output = vitest.config.outputFile
			if (resolveProgressPaths(vitest.config.root, output, options).length === 0) return
			const hasJson = vitest.config.reporters.some(
				(entry) => Array.isArray(entry) && entry[0] === 'json',
			)
			const hasTerminal = vitest.config.reporters.some((entry) => {
				const name = Array.isArray(entry) ? entry[0] : undefined
				return (
					name === 'dot' ||
					name === 'minimal' ||
					name === 'verbose' ||
					name === 'tree' ||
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
