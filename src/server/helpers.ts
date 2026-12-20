import type { BigIntStats } from 'node:fs'
import type { Socket } from 'node:net'
import type { ChooserRequest, WaitOptions } from '@src/core'
import type { FileChooser, Page } from 'playwright'
import type { SerializedError, TestCase, TestModule, TestSuite } from 'vitest/node'
import type {
	CacheFile,
	CacheIdentity,
	CacheModule,
	CacheOptions,
	CachePackage,
	CacheTool,
	ChildHandle,
	ChooserContext,
	HostLoad,
	InventoryOptions,
	NodeScriptOptions,
	NodeScriptResult,
	ProgressConsoleFilter,
	ProgressDisplayMode,
	ProgressDrift,
	ProgressError,
	ProgressEvent,
	ProgressFailure,
	ProgressFailureOptions,
	ProgressHeartbeatEvent,
	ProgressProject,
	ProgressPulseOptions,
	ProgressReporterOptions,
	ProgressRun,
	ProgressSpan,
	ProgressSpanEvent,
	ProgressSpanOptions,
	ProgressStreamInterface,
	ProgressSummaryOptions,
	ScratchIdentity,
	ScratchInterface,
	UpgradeOptions,
	UpgradeResult,
} from './types.js'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
	closeSync,
	constants,
	existsSync,
	fstatSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	opendirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { request as requestHTTP } from 'node:http'
import { createRequire } from 'node:module'
import { cpus, freemem, tmpdir, totalmem } from 'node:os'
import { dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { createStyler, strip, stripControls } from '@orkestrel/console'
import {
	attempt,
	holds,
	isArray,
	isFunction,
	isInteger,
	isNumber,
	isObject,
	isRecord,
	isString,
} from '@orkestrel/contract'
import { createNDJSONParser } from '@orkestrel/ndjson'
import { checkBounds, waitForDelay, waitForEvent } from '@src/core'
import {
	CACHE_ENTRY_LIMIT,
	CACHE_ENVIRONMENT,
	CACHE_FILE_LIMIT,
	CACHE_LIFECYCLES,
	CACHE_LIMIT,
	CACHE_PACKAGE_LIMIT,
	CACHE_STALE_MS,
	PROGRESS_BRAND,
	PROGRESS_CONSOLE_BRAND,
	PROGRESS_DIFF_LIMIT,
	PROGRESS_DIFF_LINES,
	PROGRESS_LABELS,
	PROGRESS_MESSAGE_LIMIT,
	PROGRESS_SCOPES,
	PROGRESS_SPAN_LIMIT,
	PROGRESS_TRACE_PREFIX,
	PROGRESS_VERSION,
	REMOVE_TREE_MAX_ATTEMPTS,
	REMOVE_TREE_RETRY_DELAY_MS,
	REMOVE_TREE_RETRYABLE_CODES,
} from './constants.js'
import { isProgressEvent } from './validators.js'

/**
 * Reads the lowercase hexadecimal SHA-256 digest of a captured file's bytes.
 *
 * @param path - The absolute screenshot path returned by the browser provider.
 * @throws Thrown when the path is relative or the file cannot be read.
 * @remarks Register a browser command that checks Vitest's file-access policy before calling this
 * helper. Only the digest crosses back to the browser; the file is read in Node.
 * @example
 * ```ts
 * const digest = await readCapture(written)
 * ```
 */
export async function readCapture(path: string): Promise<string> {
	if (!isAbsolute(path)) throw new Error(`Capture path must be absolute: ${path}`)
	return createHash('sha256')
		.update(await readFile(path))
		.digest('hex')
}

/**
 * Resolves a target that stays below a root directory.
 *
 * @param root - The absolute root directory.
 * @param target - The relative or absolute target to resolve.
 * @returns The absolute target, or `undefined` when the target resolves outside the root.
 */
export function resolveContained(root: string, target: string): string | undefined {
	const candidate = resolve(root, target)
	const contained = relative(root, candidate)
	// `relative` answers with an absolute path where the target carries a root of its own — a second
	// drive letter or a UNC share on Windows — and that spelling names no ancestor, so the `..` tests
	// miss it and containment turns on `isAbsolute`.
	if (contained === '..' || contained.startsWith(`..${sep}`) || isAbsolute(contained)) {
		return undefined
	}
	return candidate
}

/**
 * Resolves a target that stays below a root directory, refusing a path outside it.
 *
 * @param root - The absolute root directory.
 * @param target - The relative or absolute target to resolve.
 * @returns The absolute target below the root.
 * @throws An `Error` reading `Path outside scratch directory: <target>` when the target resolves outside the
 * root.
 * @remarks This is {@link resolveContained} with the refusal every contained scratch operation makes
 * of a path outside the root, so the check and its one message are stated once. Read `resolveContained` where
 * a path outside the root is an answer rather than a refusal.
 *
 * @example
 * ```ts
 * import { requireContained } from '@orkestrel/test/server'
 *
 * requireContained('/scratch', 'nested/file.txt') // '/scratch/nested/file.txt'
 *
 * // Throws Error: Path outside scratch directory: ../escape.ts
 * requireContained('/scratch', '../escape.ts')
 * ```
 */
export function requireContained(root: string, target: string): string {
	const candidate = resolveContained(root, target)
	if (candidate === undefined) throw new Error(`Path outside scratch directory: ${target}`)
	return candidate
}

/**
 * Reads the identity of one allocated directory off a host status.
 *
 * @param status - The bigint status read from the directory's path with `{ bigint: true }`.
 * @returns The device, index node, and creation time in nanoseconds that together name the allocation.
 *
 * @example
 * ```ts
 * import { statSync } from 'node:fs'
 * import { readIdentity } from '@orkestrel/test/server'
 *
 * const status = statSync('/scratch', { bigint: true })
 *
 * readIdentity(status) // { birth: status.birthtimeNs, device: status.dev, inode: status.ino }
 * ```
 */
export function readIdentity(status: BigIntStats): ScratchIdentity {
	return { birth: status.birthtimeNs, device: status.dev, inode: status.ino }
}

/**
 * Reports whether a contained entry exists under a scratch directory without following its final link.
 *
 * @param root - The absolute scratch directory path.
 * @param target - The relative or absolute contained entry to inspect.
 * @returns True if the root directory and entry exist; false otherwise.
 * @throws Thrown when the target resolves outside the root, the root is a symbolic link or not a directory,
 * or the host refuses to inspect either path.
 * @remarks Checks containment before inspecting the root. Intermediate links are followed; a
 * dangling final link counts as present. The root's allocation identity is not checked.
 *
 * @example
 * ```ts
 * import { createScratch, hasScratchPath } from '@orkestrel/test/server'
 *
 * const scratch = createScratch({ files: { 'entry.txt': 'present' } })
 * try {
 * 	hasScratchPath(scratch.path, 'entry.txt') // true
 * 	hasScratchPath(scratch.path, 'missing.txt') // false
 * } finally {
 * 	scratch.destroy()
 * }
 * ```
 */
export function hasScratchPath(root: string, target: string): boolean {
	const candidate = requireContained(root, target)
	const rootStatus = lstatSync(root, { throwIfNoEntry: false })
	if (rootStatus === undefined) return false
	if (rootStatus.isSymbolicLink()) throw new Error('Scratch directory is a symbolic link')
	if (!rootStatus.isDirectory()) throw new Error('Scratch path is not a directory')

	return lstatSync(candidate, { throwIfNoEntry: false }) !== undefined
}

/**
 * Reads the `code` an unknown thrown value carries.
 *
 * @param error - The thrown value to read.
 * @returns The string `code` the value carries, or `undefined` when it carries none.
 * @remarks The read is contained on its own terms: a value that is not an object, one carrying no
 * `code`, and one carrying a `code` that is not a string all answer `undefined`. A null-prototype
 * object is read the same way, because the key is tested with `in` rather than through
 * `hasOwnProperty`.
 *
 * @example
 * ```ts
 * import { readFileSync } from 'node:fs'
 * import { captureError } from '@orkestrel/test'
 * import { readErrorCode } from '@orkestrel/test/server'
 *
 * readErrorCode(captureError(() => readFileSync('/scratch/absent.txt', 'utf8'))) // 'ENOENT'
 * readErrorCode(new Error('refused')) // undefined
 * ```
 */
export function readErrorCode(error: unknown): string | undefined {
	return isObject(error) && 'code' in error && isString(error.code) ? error.code : undefined
}

/**
 * Reports whether two directory identities name the same allocation.
 *
 * @param current - The identity read from the path.
 * @param allocation - The identity recorded when the directory was allocated.
 * @returns True if the device, the index node, and the creation time all match; false otherwise.
 * @remarks All three fields are compared because none of them alone identifies an allocation. A
 * device is shared by every directory on one filesystem, an index node is reused after its directory
 * is removed, and a creation time repeats within the host's timestamp resolution.
 *
 * @example
 * ```ts
 * import { statSync } from 'node:fs'
 * import { matchesIdentity, readIdentity } from '@orkestrel/test/server'
 *
 * const allocation = readIdentity(statSync('/scratch', { bigint: true }))
 *
 * matchesIdentity(readIdentity(statSync('/scratch', { bigint: true })), allocation) // true
 * matchesIdentity({ birth: 3n, device: 1n, inode: 9n }, { birth: 3n, device: 1n, inode: 2n }) // false
 * ```
 */
export function matchesIdentity(current: ScratchIdentity, allocation: ScratchIdentity): boolean {
	return (
		current.device === allocation.device &&
		current.inode === allocation.inode &&
		current.birth === allocation.birth
	)
}

/**
 * Reports whether a root-relative key matches an exclusion.
 *
 * @param key - The root-relative key to test.
 * @param exclusions - The normalized root-relative exclusion keys.
 * @returns True if an exclusion names the key or one of its ancestors; false otherwise.
 *
 * @example
 * ```ts
 * import { isExcluded } from '@orkestrel/test/server'
 *
 * isExcluded('src/index.ts', ['src']) // true
 * isExcluded('src-other/index.ts', ['src']) // false
 * ```
 */
export function isExcluded(key: string, exclusions: readonly string[]): boolean {
	return exclusions.some((rule) => rule === '' || key === rule || key.startsWith(`${rule}/`))
}

/**
 * Creates a symbolic link with a directory-junction fallback for hosts that refuse symbolic links.
 *
 * @param path - The path where the link is created.
 * @param source - The destination path the link points at.
 * @throws The original link error when its code is not `EPERM`, or when the source names an
 * existing non-directory; otherwise, any error from inspecting the source or creating the junction.
 * @remarks Only `EPERM` from the first symbolic-link attempt triggers the fallback. The fallback
 * resolves the source against the link's directory. An existing non-directory rethrows the original
 * `EPERM`, while a directory or missing source is passed to a junction attempt. A missing source is
 * accepted to create a dangling junction. Where the host creates a junction, its stored value is the
 * resolved absolute path.
 *
 * @example
 * ```ts
 * import { readFileSync } from 'node:fs'
 * import { createLink } from '@orkestrel/test/server'
 *
 * // `/scratch/source` is a directory holding `file.txt`.
 * createLink('/scratch/linked', '/scratch/source')
 *
 * readFileSync('/scratch/linked/file.txt', 'utf8') // 'linked'
 * ```
 */
export function createLink(path: string, source: string): void {
	try {
		symlinkSync(source, path)
	} catch (error) {
		if (readErrorCode(error) !== 'EPERM') throw error

		const resolved = resolve(dirname(path), source)
		const status = statSync(resolved, { throwIfNoEntry: false })
		if (status !== undefined && !status.isDirectory()) throw error
		symlinkSync(resolved, path, 'junction')
	}
}

/**
 * Removes a directory tree, retrying past a transient Windows handle-release race.
 *
 * @param path - The absolute directory to remove.
 * @throws The last removal error after {@link REMOVE_TREE_MAX_ATTEMPTS} attempts are exhausted,
 * or immediately for any error whose code is not in {@link REMOVE_TREE_RETRYABLE_CODES}.
 * @remarks On Windows, a directory that a recently exited process still holds as its current
 * working directory throws `EPERM` for a short interval after that process exits. Node's own
 * `rmSync` `maxRetries`/`retryDelay` options do not cover this error class on that host: probed
 * against a real held directory, they neither delay nor retry before rethrowing, so the retry
 * is implemented here with a synchronous sleep instead. Ten attempts 100ms apart bound the wait
 * at roughly one second. A hold that outlasts that second is {@link destroyScratch}'s case, which
 * retries every refusal inside a caller's budget rather than the codes named here.
 *
 * @example
 * ```ts
 * import { existsSync } from 'node:fs'
 * import { removeTree } from '@orkestrel/test/server'
 *
 * removeTree('/scratch/tree')
 *
 * existsSync('/scratch/tree') // false
 * ```
 */
export function removeTree(path: string): void {
	for (const [index] of Array.from({ length: REMOVE_TREE_MAX_ATTEMPTS }).entries()) {
		try {
			rmSync(path, { force: true, recursive: true })
			return
		} catch (error) {
			const code = readErrorCode(error)
			if (
				code === undefined ||
				!REMOVE_TREE_RETRYABLE_CODES.includes(code) ||
				index + 1 >= REMOVE_TREE_MAX_ATTEMPTS
			) {
				throw error
			}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, REMOVE_TREE_RETRY_DELAY_MS)
		}
	}
}

/**
 * Reads files from selected targets below a root directory.
 *
 * @param root - The root directory as a path or file URL.
 * @param targets - The files to read directly and directories to visit below the root.
 * @param options - Optional file extension and path exclusions.
 * @returns File contents keyed by sorted root-relative paths.
 * @throws When the root or a named target is a symbolic link, is not a supported entry, or resolves
 * outside the root.
 * @remarks A named file is included regardless of the extension filter. An absent extension filter
 * includes every walked file. An exclusion matches whole root-relative key segments and covers every
 * key below it, and it applies to a named target and a walked entry alike.
 */
export function readInventory(
	root: URL | string,
	targets: readonly string[],
	options?: InventoryOptions,
): Readonly<Record<string, string>> {
	const supplied = resolve(isString(root) ? root : fileURLToPath(root))
	const rootStatus = lstatSync(supplied)
	if (rootStatus.isSymbolicLink()) throw new Error('Root is a symbolic link')
	if (!rootStatus.isDirectory()) throw new Error('Root is not a directory')

	const base = realpathSync.native(supplied)
	if (targets.length === 0) return Object.fromEntries([])

	const exclusions = (options?.exclude ?? []).map((rule) => {
		const unprefixed = rule.startsWith('./') ? rule.slice(2) : rule
		const collapsed = unprefixed.replace(/\/+/g, '/')
		const untrailed = collapsed.endsWith('/') ? collapsed.slice(0, -1) : collapsed
		return untrailed === '.' ? '' : untrailed
	})
	const pending: string[] = []
	const queued = new Set<string>()
	const contents = new Map<string, string>()

	for (const target of targets) {
		const candidate = resolveContained(base, target)
		if (candidate === undefined) {
			throw new Error(`Target outside root: ${target}`)
		}

		const status = lstatSync(candidate)
		if (status.isSymbolicLink()) throw new Error(`Target is a symbolic link: ${target}`)
		if (!status.isDirectory() && !status.isFile()) {
			throw new Error(`Target is not a file or directory: ${target}`)
		}

		const physical = realpathSync.native(candidate)
		const resolved = resolveContained(base, relative(base, physical))
		if (resolved === undefined) {
			throw new Error(`Target outside root: ${target}`)
		}

		const key = relative(base, resolved).split(sep).join('/')
		if (isExcluded(key, exclusions)) continue
		if (status.isFile()) {
			contents.set(key, readFileSync(physical, 'utf8'))
			continue
		}
		if (queued.has(physical)) continue
		queued.add(physical)
		pending.push(physical)
	}

	while (pending.length > 0) {
		const directory = pending.pop()
		if (directory === undefined) continue

		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const path = resolve(directory, entry.name)
			const status = lstatSync(path)
			if (status.isSymbolicLink()) continue

			const key = relative(base, path).split(sep).join('/')
			if (isExcluded(key, exclusions)) continue

			if (status.isDirectory()) {
				const physical = realpathSync.native(path)
				const resolved = resolveContained(base, relative(base, physical))
				// Walk containment is unproven because POSIX CI skips links before `realpath`;
				// a host that resolves a walked directory outside `base` would drive this branch.
				if (resolved === undefined || queued.has(physical)) {
					continue
				}
				queued.add(physical)
				pending.push(physical)
				continue
			}

			if (
				!status.isFile() ||
				(options?.extensions !== undefined &&
					!options.extensions.some((extension) => entry.name.endsWith(extension)))
			) {
				continue
			}
			contents.set(key, readFileSync(path, 'utf8'))
		}
	}

	return Object.fromEntries(
		Array.from(contents).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
	)
}

/**
 * Reports whether a process id names a live process, reading each of its threads on Linux.
 *
 * @param pid - The process id to read.
 * @returns True if a process holds that id at the moment of the call and, on Linux, one of its
 * threads has not exited; false otherwise, including a pid the host refuses.
 * @throws Nothing. Every host refusal reads as false.
 * @remarks This is an instantaneous observation rather than a claim of ownership. A host reuses a
 * process id after the process holding it exits, so a true answer says some process holds that id at the time of the check
 * and never says it is the process the caller started. Two host answers are worth knowing. A POSIX
 * host refuses signal `0` to a process another user owns with `EPERM`, and that refusal reads as
 * false here. A pid of `0` names the caller's own process group on POSIX and the system idle process
 * on Windows, so it reads as true on both without naming a process anyone started.
 *
 * A signal reaches a Linux process that has exited but whose parent has not reaped it, so on Linux
 * the answer also reads `/proc/<pid>/task`. The process has ended only when two readings taken one
 * after the other list the same threads and every thread in both reads `Z` (exited) or `X` (dead).
 * The leader thread's own state decides nothing: a process whose main thread has exited reads `Z`
 * for its leader while another thread still runs, as a Node process does for milliseconds while its
 * worker threads stop during exit, and it reads as true. A thread whose `stat` cannot be read has
 * gone and counts as exited, and a process whose `task` directory cannot be listed reads as false.
 * The thread table is Linux's layout, so every other host keeps the signal answer.
 *
 * @example
 * ```ts
 * import { isRunning } from '@orkestrel/test/server'
 *
 * isRunning(process.pid) // true
 * isRunning(2 ** 31) // false
 * ```
 */
export function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0)
	} catch {
		return false
	}
	if (process.platform !== 'linux' || pid === 0) return true

	// The second reading catches a thread started during the first; no test can time that start.
	const directory = join('/proc', String(pid), 'task')
	const [first, second] = Array.from({ length: 2 }, () => {
		const listing = attempt(() => readdirSync(directory))
		return listing.success
			? listing.value.flatMap((thread) => {
					const status = attempt(() => readFileSync(join(directory, thread, 'stat'), 'utf8'))
					if (!status.success) return []
					const boundary = status.value.lastIndexOf(') ')
					const state = boundary < 0 ? '' : status.value.slice(boundary + 2, boundary + 3)
					return [{ thread, state }]
				})
			: undefined
	})
	if (first === undefined || second === undefined) return false
	const [listed, relisted] = [first, second].map((reading) =>
		reading
			.map(({ thread }) => thread)
			.toSorted()
			.join(' '),
	)
	return (
		listed !== relisted || [...first, ...second].some(({ state }) => state !== 'Z' && state !== 'X')
	)
}

/**
 * Waits for a socket to close, accepting a peer reset as a forced close.
 *
 * @param socket - The socket to wait on. One that has already closed resolves without listening.
 * @param options - The time bounds and abort signal.
 * @returns A promise that resolves when the socket emits `close`.
 * @throws The socket's own error when its code is not `ECONNRESET`, the abort reason, or an `Error`
 * when a bound is invalid or the socket does not close within the budget.
 * @remarks Default budget: `1000` milliseconds. A reset is the peer forcing the connection down, and
 * the socket still emits `close` afterwards, so `ECONNRESET` is waited past rather than raised while
 * every other error ends the wait. The interval is validated for consistency with the wait family but
 * is not used, because this helper parks on the socket's events. Both listeners are removed on every
 * settlement, so a caller may wait on one socket repeatedly.
 *
 * @example
 * ```ts
 * import { connect, createServer } from 'node:net'
 * import { createLoopback, waitForSocketClose } from '@orkestrel/test/server'
 *
 * const loopback = await createLoopback(createServer((socket) => socket.end()))
 * const client = connect(loopback.port, '127.0.0.1')
 *
 * await waitForSocketClose(client, { budget: 1000 }) // undefined
 * client.destroyed // true
 *
 * await loopback.destroy()
 * ```
 */
export async function waitForSocketClose(socket: Socket, options?: WaitOptions): Promise<void> {
	const budget = options?.budget ?? 1000
	const interval = options?.interval ?? 10
	checkBounds('Socket', budget, interval)

	const signal = options?.signal
	signal?.throwIfAborted()
	if (socket.closed) return

	// The resolvers are the listeners themselves, so the same references remove them afterwards.
	const closed = Promise.withResolvers<boolean>()
	const failed = Promise.withResolvers<NodeJS.ErrnoException>()
	const expiry = Promise.withResolvers<never>()
	const aborted = Promise.withResolvers<never>()
	const subscription = new AbortController()
	socket.on('close', closed.resolve)
	socket.on('error', failed.resolve)
	signal?.addEventListener('abort', () => aborted.reject(signal.reason), {
		once: true,
		signal: subscription.signal,
	})
	const timer = setTimeout(() => {
		expiry.reject(new Error(`Socket did not close within ${budget}ms`))
	}, budget)

	try {
		const error = await Promise.race([
			closed.promise.then(() => undefined),
			failed.promise,
			expiry.promise,
			aborted.promise,
		])
		if (error === undefined) return
		if (error.code !== 'ECONNRESET') throw error
		await Promise.race([closed.promise, expiry.promise, aborted.promise])
	} finally {
		clearTimeout(timer)
		subscription.abort()
		socket.off('close', closed.resolve)
		socket.off('error', failed.resolve)
	}
}

/**
 * Destroys a scratch directory, retrying until the host releases it.
 *
 * @param scratch - The scratch directory to destroy.
 * @param options - The time bounds and abort signal.
 * @returns A promise that resolves after `destroy()` returns without throwing.
 * @throws The abort reason, or an `Error` when a bound is invalid or the budget elapses. The
 * exhaustion error carries the last host refusal as its `cause`.
 * @remarks Default budget: `10000` milliseconds. Default interval: `25` milliseconds. A host holds a
 * directory for a short interval after the process that held it exits, and a recently stopped child's
 * working directory is the case this exists for, so removal is attempted until the host lets go
 * rather than exactly once. {@link ScratchInterface.destroy} stays synchronous and is unchanged; this
 * is the bounded retry around it. A directory nothing releases still fails, with the host's own
 * refusal as the `cause`.
 *
 * Every refusal is retried, deliberately, and that is wider than {@link removeTree}'s policy: that
 * one retries the codes {@link REMOVE_TREE_RETRYABLE_CODES} names and rethrows the rest at once.
 * The hold this waits out is not classifiable across hosts — Windows reports a working-directory
 * hold as `EPERM`, POSIX hosts and network filesystems report their own — so a code list here would
 * be a list of the hosts it had been run on. The residual is the cost of that: a fault no wait can
 * clear, such as a path removed from under the allocation or a permission the process never had,
 * spends the whole budget before it surfaces, and it surfaces wrapped in the exhaustion error with
 * the host's refusal as `cause` rather than by identity. Pass a shorter `budget` or a `signal`
 * wherever a caller must bound that cost.
 */
export async function destroyScratch(
	scratch: ScratchInterface,
	options?: WaitOptions,
): Promise<void> {
	const budget = options?.budget ?? 10_000
	const interval = options?.interval ?? 25
	checkBounds('Scratch', budget, interval)

	const start = performance.now()
	while (true) {
		options?.signal?.throwIfAborted()
		try {
			scratch.destroy()
			return
		} catch (error) {
			if (performance.now() - start >= budget) {
				throw new Error(`Scratch directory was not destroyed within ${budget}ms`, {
					cause: error,
				})
			}
		}
		const signal = options?.signal
		if (signal === undefined) {
			await waitForDelay(interval)
		} else {
			signal.throwIfAborted()
			const cleanup = new AbortController()
			const timer = Promise.withResolvers<void>()
			const handle = setTimeout(timer.resolve, interval)
			const aborted = new Promise<never>((_resolve, reject) => {
				signal.addEventListener('abort', () => reject(signal.reason), {
					once: true,
					signal: cleanup.signal,
				})
			})
			try {
				await Promise.race([timer.promise, aborted])
			} finally {
				clearTimeout(handle)
				cleanup.abort()
			}
		}
	}
}

/**
 * Reads the loop clock Node stamps on an armed timer, in whole milliseconds.
 *
 * @returns The reading since the loop's timer base, independent of `performance.now()`.
 * @throws Thrown when Node's `Timeout` carries no numeric `_idleStart` field.
 * @remarks Node refreshes libuv's clock when arming a timer and records it in the undocumented
 * `_idleStart` field. Compare these readings with each other, never with another clock.
 * @example
 * ```ts
 * const before = readLoopClock()
 * alignLoopClock()
 * readLoopClock() > before // true
 * ```
 */
export function readLoopClock(): number {
	const timer = setTimeout(() => undefined, 1)
	clearTimeout(timer)
	const stamp: unknown = Reflect.get(timer, '_idleStart')
	if (!isNumber(stamp)) throw new Error('the armed timer carries no numeric _idleStart stamp')
	return stamp
}

/**
 * Spins synchronously past a loop-clock tick and an optional millisecond offset.
 *
 * @param offset - The milliseconds to spin after the tick. Default: `0`.
 * @remarks The spin holds the calling macrotask so libuv cannot refresh the clock through a yield.
 * An offset near 1 arms a subsequent timer late in a millisecond, exposing timer truncation.
 * @example
 * ```ts
 * alignLoopClock(0.9)
 * const started = performance.now()
 * await waitForDelay(10)
 * performance.now() - started >= 10 - TIMER_LEAD // true
 * ```
 */
export function alignLoopClock(offset = 0): void {
	const tick = readLoopClock()
	while (readLoopClock() === tick) {
		// A yield would let libuv refresh the clock outside this macrotask.
	}
	const crossed = performance.now()
	while (performance.now() - crossed < offset) {
		// Keep the offset within the same macrotask.
	}
}

/**
 * Reads the V8 collector, exposing it at runtime when the process started without `--expose-gc`.
 *
 * @returns A function that runs one full collection.
 * @throws Thrown when the runtime exposes no `gc` function after the flag is set. The error reads
 * `Expected gc to be a function after setFlagsFromString('--expose-gc'), got <typeof>`.
 * @remarks The flag is set through `v8.setFlagsFromString` and the collector read from a fresh
 * context, so a test needs no launch flag. A collection is a request to V8, so pair it with
 * {@link settleHeap} before reading `process.memoryUsage()`.
 *
 * @example
 * ```ts
 * import { readCollector } from '@orkestrel/test/server'
 *
 * const collect = readCollector()
 * collect() // runs one full collection
 * ```
 */
export function readCollector(): () => void {
	setFlagsFromString('--expose-gc')
	const collect: unknown = runInNewContext('gc')
	// Node defines gc in every fresh context after the flag is set, so the refusal is unproven; a runtime that ignores --expose-gc would drive it.
	if (!isFunction(collect)) {
		throw new Error(
			`Expected gc to be a function after setFlagsFromString('--expose-gc'), got ${typeof collect}`,
		)
	}
	return () => void collect()
}

/**
 * Runs three collections with a real timer turn between each, so closes, finalizers, and
 * weak-reference callbacks can run before the heap is read.
 *
 * @param collect - The collector {@link readCollector} returns.
 * @remarks Each turn is a real 10-millisecond delay that yields to queued closes and finalization
 * callbacks between collections; it waits on no other process.
 *
 * @example
 * ```ts
 * import { readCollector, settleHeap } from '@orkestrel/test/server'
 *
 * await settleHeap(readCollector())
 * process.memoryUsage().heapUsed // the heap after the collections settle
 * ```
 */
export async function settleHeap(collect: () => void): Promise<void> {
	collect()
	await waitForDelay(10)
	collect()
	await waitForDelay(10)
	collect()
}

/**
 * Drives a real client upgrade request against a loopback port and reports what the server did.
 *
 * @param port - The port the server listens on at `127.0.0.1`.
 * @param options - Optional request path, offered subprotocols, time bounds, and abort signal.
 * @returns A promise resolving to the server's answer: a claimed upgrade with the protocol it
 * selected, or a refusal with the status it answered.
 * @throws The client's own transport error, such as the `ECONNREFUSED` a closed port answers, the
 * abort reason, or an `Error` when a bound is invalid or the server does not answer within the
 * budget.
 * @remarks Default budget: `1000` milliseconds. The request carries `Connection: Upgrade` and
 * `Upgrade: websocket`, which is what makes a server's `upgrade` handler the one that answers it.
 * The `upgrade`, `response`, and `error` events are mutually exclusive in practice and the promise
 * settles on whichever arrives first, so a second event changes nothing. The client socket is
 * destroyed before every settlement, on the claimed path because an upgraded socket is detached from
 * the request and outlives it otherwise. The request is made with no agent, so no pooled connection
 * survives the call to keep a suite's event loop alive.
 *
 * A server that accepts the connection and answers nothing raises no transport error, so the budget
 * is what ends that call: the rejection names the port and path it was waiting on. The interval is
 * validated for consistency with the wait family but is not used, because this helper parks on the
 * request's events.
 *
 * A `101` is the claimed path's status on the wire and is deliberately not reported: `status` is the
 * refused arm's member, and a claimed upgrade produced no plain answer.
 * @example
 * ```ts
 * const answer = await requestUpgrade(loopback.port, { path: '/socket', protocols: ['chat'] })
 * // { claimed: true, protocol: 'chat' }
 * ```
 */
export async function requestUpgrade(
	port: number,
	options?: UpgradeOptions,
): Promise<UpgradeResult> {
	const budget = options?.budget ?? 1000
	const interval = options?.interval ?? 10
	checkBounds('Upgrade', budget, interval)

	const signal = options?.signal
	signal?.throwIfAborted()

	const path = options?.path ?? '/'
	const target = `127.0.0.1:${port}${path}`
	const headers: Record<string, string> = { connection: 'Upgrade', upgrade: 'websocket' }
	const protocols = options?.protocols ?? []
	if (protocols.length > 0) headers['sec-websocket-protocol'] = protocols.join(', ')

	const request = requestHTTP({ agent: false, headers, host: '127.0.0.1', path, port })
	const settled = Promise.withResolvers<UpgradeResult>()
	const expiry = Promise.withResolvers<never>()
	const aborted = Promise.withResolvers<never>()
	const subscription = new AbortController()
	request.on('upgrade', (response, socket) => {
		const protocol = response.headers['sec-websocket-protocol']
		socket.destroy()
		settled.resolve({ claimed: true, protocol })
	})
	request.on('response', (response) => {
		const status = response.statusCode
		response.destroy()
		request.destroy()
		// A client response reaches this listener only after its status line is parsed, so the
		// refusal is unproven; the server-side `IncomingMessage` that shares this type carries no
		// status and would drive it.
		if (status === undefined) {
			settled.reject(new Error(`Upgrade request to ${target} was answered without a status`))
			return
		}
		settled.resolve({ claimed: false, status })
	})
	request.on('error', (error) => {
		request.destroy()
		settled.reject(error)
	})
	signal?.addEventListener('abort', () => aborted.reject(signal.reason), {
		once: true,
		signal: subscription.signal,
	})
	const timer = setTimeout(() => {
		expiry.reject(new Error(`Upgrade request to ${target} was not answered within ${budget}ms`))
	}, budget)
	request.end()

	try {
		return await Promise.race([settled.promise, expiry.promise, aborted.promise])
	} finally {
		clearTimeout(timer)
		subscription.abort()
		request.destroy()
	}
}

/**
 * Checks whether this host links a directory, by creating one link and reading through it.
 *
 * @returns True if the created link reports as a symbolic link, resolves to a directory, and reaches
 * the destination's contents; false otherwise, including every host refusal.
 * @throws Nothing the attempt itself raises. Failing to allocate the probe directory, and failing to
 * remove it afterwards, both propagate.
 * @remarks `symlinkSync(source, target, 'junction')` creates a directory junction on Windows, which
 * needs no privilege, and Node ignores the type argument off Windows, so one call covers both hosts.
 * The answer is false on a filesystem carrying neither reparse points nor symbolic links. Every call
 * probes and cleans up after itself, so a host whose answer changes is read again rather than
 * remembered.
 *
 * @example
 * ```ts
 * import { supportsDirectoryLinks } from '@orkestrel/test/server'
 *
 * supportsDirectoryLinks() // true where the host creates a symbolic link or a junction
 * ```
 */
export function supportsDirectoryLinks(): boolean {
	const directory = mkdtempSync(join(tmpdir(), 'orkestrel-test-directory-links-'))
	try {
		const source = join(directory, 'source')
		const link = join(directory, 'link')
		mkdirSync(source)
		writeFileSync(join(source, 'marker.txt'), 'marked')
		symlinkSync(source, link, 'junction')
		return (
			lstatSync(link).isSymbolicLink() &&
			statSync(link).isDirectory() &&
			readFileSync(join(link, 'marker.txt'), 'utf8') === 'marked'
		)
	} catch {
		return false
	} finally {
		removeTree(directory)
	}
}

/**
 * Checks whether this host links a file, by creating one link and reading the file through it.
 *
 * @returns True if the file's contents are readable through the link; false otherwise, including
 * every host refusal.
 * @throws Nothing the attempt itself raises. Failing to allocate the probe directory, and failing to
 * remove it afterwards, both propagate.
 * @remarks `symlinkSync(source, target, 'file')` needs the symbolic-link privilege, which Windows
 * grants under Developer Mode or administrator rights and refuses with `EPERM` otherwise, so the
 * answer is true on POSIX and on a privileged Windows host. Where it is false, no mechanism reaches a
 * file through a link and a proof that reads one back cannot run. This is a separate question from
 * {@link supportsDirectoryLinks}, which an unprivileged Windows host answers true through a junction
 * while answering this one false.
 */
export function supportsFileLinks(): boolean {
	const directory = mkdtempSync(join(tmpdir(), 'orkestrel-test-file-links-'))
	try {
		const source = join(directory, 'source.txt')
		const link = join(directory, 'link.txt')
		writeFileSync(source, 'linked')
		symlinkSync(source, link, 'file')
		return readFileSync(link, 'utf8') === 'linked'
	} catch {
		return false
	} finally {
		removeTree(directory)
	}
}

/**
 * Checks whether POSIX permission bits round-trip through this host's `chmod` and `stat`.
 *
 * @returns True if a directory created with mode `0o700` reports that mode back; false otherwise,
 * including every host refusal.
 * @throws Nothing the attempt itself raises. Failing to allocate the probe directory, and failing to
 * remove it afterwards, both propagate.
 * @remarks POSIX reports `mode & 0o777 === 0o700` and Windows reports `0o666` regardless, so the
 * answer is true on POSIX and false on Windows. Storing a bit is a narrower question than enforcing
 * it: a POSIX host running as uid `0` stores every bit faithfully and is exempt from the access check the
 * bits describe, so a caller that needs a permission to be enforced probes the refusal it needs
 * rather than reading this.
 *
 * @example
 * ```ts
 * import { supportsMode } from '@orkestrel/test/server'
 *
 * supportsMode() // true on a POSIX host, false on Windows
 * ```
 */
export function supportsMode(): boolean {
	const directory = mkdtempSync(join(tmpdir(), 'orkestrel-test-mode-'))
	try {
		const path = join(directory, 'moded')
		mkdirSync(path, { mode: 0o700 })
		return (statSync(path).mode & 0o777) === 0o700
	} catch {
		return false
	} finally {
		removeTree(directory)
	}
}

/**
 * Checks whether this host treats two names differing only by case as distinct files.
 *
 * @returns True if `A` and `a` hold the contents each was written with; false otherwise, including
 * every host refusal.
 * @throws Nothing the attempt itself raises. Failing to allocate the probe directory, and failing to
 * remove it afterwards, both propagate.
 * @remarks The names `A` and `a` differ by case and by nothing else, which is what makes the reading
 * an answer about case folding rather than an answer about two unrelated files. A case-folding volume
 * routes the second write onto the first entry, so reading the first back returns the second's
 * contents and the answer is false. The answer is true on a typical POSIX host and false on a
 * case-folding Windows or macOS volume.
 *
 * @example
 * ```ts
 * import { supportsCase } from '@orkestrel/test/server'
 *
 * supportsCase() // true on a case-sensitive volume, false on a case-folding one
 * ```
 */
export function supportsCase(): boolean {
	const directory = mkdtempSync(join(tmpdir(), 'orkestrel-test-case-'))
	try {
		const upper = join(directory, 'A')
		const lower = join(directory, 'a')
		writeFileSync(upper, 'upper')
		writeFileSync(lower, 'lower')
		return readFileSync(upper, 'utf8') === 'upper' && readFileSync(lower, 'utf8') === 'lower'
	} catch {
		return false
	} finally {
		removeTree(directory)
	}
}

/**
 * Checks whether this host accepts a filename carrying a raw byte no UTF-8 decoder resolves.
 *
 * @returns True if a name ending in byte `0x80` is written and read back; false otherwise, including
 * every host refusal.
 * @throws Nothing the attempt itself raises. Failing to allocate the probe directory, and failing to
 * remove it afterwards, both propagate.
 * @remarks Byte `0x80` is an invalid UTF-8 lead byte. POSIX stores the name verbatim and Windows
 * rejects it with `ENOENT`, so the answer is true on POSIX and false on Windows. The path is passed
 * as a `Buffer` because the byte survives no string round trip.
 *
 * @example
 * ```ts
 * import { supportsBytes } from '@orkestrel/test/server'
 *
 * supportsBytes() // true on a POSIX host, false on Windows
 * ```
 */
export function supportsBytes(): boolean {
	const directory = mkdtempSync(join(tmpdir(), 'orkestrel-test-bytes-'))
	try {
		const name = Buffer.concat([Buffer.from(`${directory}${sep}`), Buffer.from([0x80])])
		writeFileSync(name, 'raw')
		return readFileSync(name, 'utf8') === 'raw'
	} catch {
		return false
	} finally {
		removeTree(directory)
	}
}

/**
 * Observes a native chooser before activating its input and supplies the verified chooser's fixture bytes.
 *
 * @param context - The real Playwright page and tester frame supplied by Vitest.
 * @param request - The resolved input selector, fixture selection, activation method, and wait budget.
 * @returns A promise resolving after the expected chooser receives the files and its observer is released.
 * @throws When activation fails, no chooser opens, another input opens it, the page closes, or fixture bytes are invalid.
 * @remarks Register this function as the `chooseFiles` command in the workspace's `configs/commands.ts`, the
 * module the root configuration passes to every browser project as `test.browser.commands`. It never falls
 * back to direct file assignment.
 * @example
 * ```ts
 * // configs/commands.ts
 * import { chooseFiles } from '@orkestrel/test/server'
 * import type { BrowserConfigOptions } from 'vitest/node'
 *
 * export const commands: Readonly<NonNullable<BrowserConfigOptions['commands']>> = Object.freeze({
 * 	chooseFiles,
 * })
 * ```
 */
export async function chooseFiles(context: ChooserContext, request: ChooserRequest): Promise<void> {
	const budget = request.budget ?? 1000
	checkBounds('File chooser', budget, 0)
	if (budget === 0) throw new Error('File chooser budget must be positive')
	const files = request.files.map((file) => {
		if (file.bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255))
			throw new Error('Fixture file bytes must be integers from 0 to 255')
		return { name: file.name, mimeType: file.mime, buffer: Buffer.from(file.bytes) }
	})
	const target = await context.iframe.locator(request.selector).elementHandle({ timeout: budget })
	if (target === null) throw new Error('Native file input disappeared before activation')
	const controller = new AbortController()
	try {
		if (
			!(await target.evaluate(
				(element) =>
					element.nodeName === 'INPUT' && element.getAttribute('type')?.toLowerCase() === 'file',
			))
		)
			throw new Error('Resolved target is not a native file input')
		if (
			request.keyboard &&
			!(await target.evaluate((element) => element === element.ownerDocument.activeElement))
		)
			throw new Error('Native file input lost keyboard focus before activation')
		const observed = waitForEvent<readonly [event: FileChooser | Page]>(
			(listener) => {
				context.page.on('filechooser', listener)
				context.page.on('close', listener)
				return () => {
					context.page.off('filechooser', listener)
					context.page.off('close', listener)
				}
			},
			'native file chooser',
			{ budget, signal: controller.signal },
		)
		const activated = request.keyboard
			? target.press('Enter', { timeout: budget })
			: target.click({ timeout: budget })
		const joined = Promise.all([observed, activated])
		// The first failure or the joint success ends this wait; the observer is released next, and the
		// settled results then say whether a chooser opened even where activation failed.
		await Promise.allSettled([joined])
		controller.abort()
		const [result] = await Promise.allSettled([observed, activated])
		const [event] = result.status === 'fulfilled' ? result.value : []
		const chooser = event !== undefined && 'element' in event ? event : undefined
		try {
			// Both promises have settled, so this rethrows the activation or observation failure by identity.
			await joined
			if (chooser === undefined)
				throw new Error('Page closed before the native file chooser opened')
			if (!(await chooser.element().evaluate((element, expected) => element === expected, target)))
				throw new Error('Native file chooser belongs to a different input')
			await chooser.setFiles(files, { timeout: budget })
		} finally {
			await chooser?.element().dispose()
		}
	} finally {
		controller.abort()
		await target.dispose()
	}
}

/**
 * Normalizes a module or stack-frame path to the form a progress line carries.
 *
 * @param file - The path Vitest reports, a Vite `/@fs/` path included.
 * @param root - The run's root directory.
 * @returns The path relative to the root with `/` separators, or the path unchanged when it resolves
 * outside the root.
 *
 * @example
 * ```ts
 * import { normalizeProgressPath } from '@orkestrel/test/server'
 *
 * normalizeProgressPath('/work/tests/a.test.ts', '/work') // 'tests/a.test.ts'
 * normalizeProgressPath('/elsewhere/b.ts', '/work') // '/elsewhere/b.ts'
 * ```
 */
export function normalizeProgressPath(file: string, root: string): string {
	const named = file.startsWith('/@fs/') ? file.slice('/@fs/'.length) : file
	// Vite's `fsPathFromId` restores the root slash a `/@fs/` prefix absorbs unless a volume opens the rest.
	const absolute =
		named === file || named.startsWith('/') || /^[a-z]:/iu.test(named) ? named : `/${named}`
	const path = relative(root, absolute).replaceAll('\\', '/')
	return path === '..' || path.startsWith('../') || isAbsolute(path) ? file : path
}

/**
 * Extracts the message line and location a progress line keeps from one Vitest error.
 *
 * @param error - The serialized error Vitest reports.
 * @param root - The run's root directory, which the location is relative to.
 * @returns The error's name and first message line, capped at `PROGRESS_MESSAGE_LIMIT` characters,
 * and the first stack frame outside `node_modules`, or the first frame when every frame sits there.
 *
 * @example
 * ```ts
 * import { extractProgressError } from '@orkestrel/test/server'
 *
 * extractProgressError(
 * 	{
 * 		name: 'AssertionError',
 * 		message: 'expected 1 to be 2\nfull diff',
 * 		stacks: [{ method: '', file: '/work/tests/a.test.ts', line: 4, column: 9 }],
 * 	},
 * 	'/work',
 * )
 * // { message: 'AssertionError: expected 1 to be 2', location: 'tests/a.test.ts:4:9' }
 * ```
 */
export function extractProgressError(error: SerializedError, root: string): ProgressError {
	const [line = ''] = stripVTControlCharacters(`${error.name ?? 'Error'}: ${error.message}`).split(
		/\r?\n/u,
	)
	const message = line.replaceAll('\r', '').slice(0, PROGRESS_MESSAGE_LIMIT)
	const causeRecord = isRecord(error.cause) ? error.cause : undefined
	const cause =
		causeRecord !== undefined && isString(causeRecord.message)
			? stripVTControlCharacters(
					`${isString(causeRecord.name) ? causeRecord.name : 'Error'}: ${causeRecord.message}`,
				)
					.split(/\r?\n/u)[0]
					?.replaceAll('\r', '')
					.slice(0, PROGRESS_MESSAGE_LIMIT)
			: undefined
	const causeFrames =
		causeRecord !== undefined && isArray(causeRecord.stacks)
			? causeRecord.stacks.flatMap((entry) =>
					isRecord(entry) && isString(entry.file) && isNumber(entry.line) && isNumber(entry.column)
						? [{ file: entry.file, line: entry.line, column: entry.column }]
						: [],
				)
			: []
	const frame =
		error.stacks?.find((stack) => !stack.file.includes('node_modules')) ??
		causeFrames.find((stack) => !stack.file.includes('node_modules')) ??
		error.stacks?.[0] ??
		causeFrames[0]
	const rawDiff =
		isString(error.diff) && error.diff.length > 0
			? error.diff
			: isString(error.expected) || isString(error.actual)
				? `- Expected\n${isString(error.expected) ? error.expected : ''}\n+ Received\n${isString(error.actual) ? error.actual : ''}`
				: undefined
	const trimmedDiffLines =
		rawDiff === undefined
			? []
			: stripVTControlCharacters(rawDiff).replaceAll('\r\n', '\n').replaceAll('\r', '').split('\n')
	const lastDiffLine = trimmedDiffLines.findLastIndex((entry) => entry.length > 0)
	const nonEmptyDiffLines = lastDiffLine < 0 ? [] : trimmedDiffLines.slice(0, lastDiffLine + 1)
	const diff =
		nonEmptyDiffLines.length === 0
			? undefined
			: (nonEmptyDiffLines.length > PROGRESS_DIFF_LINES
					? [
							...nonEmptyDiffLines.slice(0, PROGRESS_DIFF_LINES),
							`... (+${nonEmptyDiffLines.length - PROGRESS_DIFF_LINES} lines)`,
						]
					: nonEmptyDiffLines
				)
					.join('\n')
					.slice(0, PROGRESS_DIFF_LIMIT)
	return {
		message,
		...(frame === undefined
			? {}
			: { location: `${normalizeProgressPath(frame.file, root)}:${frame.line}:${frame.column}` }),
		...(cause === undefined ? {} : { cause }),
		...(diff === undefined || diff.length === 0 ? {} : { diff }),
	}
}

/**
 * Reports whether a collected case is one the run plans to report.
 *
 * @param test - A Vitest case, or any value carrying its `options.mode`.
 * @returns True if the case's mode is `run` or `only`; false for a case that `skip`, `todo`, or a
 * name filter removed.
 *
 * @example
 * ```ts
 * import { matchesPlannedCase } from '@orkestrel/test/server'
 *
 * matchesPlannedCase({ options: { mode: 'run' } }) // true
 * matchesPlannedCase({ options: { mode: 'skip' } }) // false
 * ```
 */
export function matchesPlannedCase(test: { readonly options: { readonly mode: string } }): boolean {
	return test.options.mode === 'run' || test.options.mode === 'only'
}

/**
 * Checks whether a value is a progress reporter from any copy of this package, by the brand each
 * one carries under `PROGRESS_BRAND`.
 *
 * @param value - The value to inspect, such as an entry of `vitest.config.reporters`.
 * @returns True if the value holds an own `PROGRESS_BRAND` property whose value is the value
 * itself; false otherwise, a value whose inspection throws included.
 * @remarks A configuration that imports the package by a file path loads a separate copy of the
 * module for each evaluation, so an `instanceof` check against one copy's class misses the
 * reporters another copy made, and the brand recognizes them all.
 *
 * @example
 * ```ts
 * import { matchesProgressReporter, ProgressReporter } from '@orkestrel/test/server'
 *
 * matchesProgressReporter(new ProgressReporter()) // true
 * matchesProgressReporter('dot') // false
 * ```
 */
export function matchesProgressReporter(value: unknown): boolean {
	return holds(
		() =>
			isObject(value) &&
			Object.hasOwn(value, PROGRESS_BRAND) &&
			Reflect.get(value, PROGRESS_BRAND) === value,
	)
}

/**
 * Reads the bytes a file holds when it is opened, leaving out every byte appended during the read.
 *
 * @param path - The file to read.
 * @returns The bytes up to the length the file had at open.
 * @throws Thrown when the host refuses to open, inspect, or read the file.
 *
 * @example
 * ```ts
 * import { writeFileSync } from 'node:fs'
 * import { readFileSnapshot } from '@orkestrel/test/server'
 *
 * writeFileSync('progress.jsonl', '{"event":"init"}\n')
 * readFileSnapshot('progress.jsonl').length // 17
 * ```
 */
export function readFileSnapshot(path: string): Buffer {
	const descriptor = openSync(path, 'r')
	try {
		const bytes = Buffer.alloc(fstatSync(descriptor).size)
		return bytes.subarray(0, readSync(descriptor, bytes, 0, bytes.length, 0))
	} finally {
		closeSync(descriptor)
	}
}

/**
 * Filters the progress lines of one event.
 *
 * @typeParam TName - The event to keep.
 * @param events - The lines to filter.
 * @param name - The event to keep.
 * @returns The matching lines in order.
 *
 * @example
 * ```ts
 * import { filterProgressEvents } from '@orkestrel/test/server'
 *
 * filterProgressEvents(
 * 	[
 * 		{ event: 'cancel', reason: 'test-failure', wall: 1, time: 2, pid: 3 },
 * 		{ event: 'ready', project: 'unit', id: 'a', name: 'adds', time: 3, pid: 3 },
 * 	],
 * 	'cancel',
 * ).length // 1
 * ```
 */
export function filterProgressEvents<TName extends ProgressEvent['event']>(
	events: readonly ProgressEvent[],
	name: TName,
): ReadonlyArray<Extract<ProgressEvent, { readonly event: TName }>> {
	return events.filter(
		(event): event is Extract<ProgressEvent, { readonly event: TName }> => event.event === name,
	)
}

/**
 * Extracts the progress lines a text holds, skipping a partial last line.
 *
 * @param text - Progress file text, live or finished.
 * @returns Each complete line's event, in file order. The text after the last line feed is a line
 * the writer can still be appending, so it is never decoded.
 * @throws Thrown when a complete line is not valid JSON, is not a progress event, or is an `init`
 * line of another format version.
 *
 * @example
 * ```ts
 * import { extractProgressEvents } from '@orkestrel/test/server'
 *
 * extractProgressEvents(
 * 	'{"event":"cancel","reason":"test-failure","wall":1,"time":2,"pid":3}\n{"event":"ca',
 * ).length // 1
 * ```
 */
export function extractProgressEvents(text: string): readonly ProgressEvent[] {
	return createNDJSONParser()
		.parse(text)
		.map((value, index) => {
			if (!isProgressEvent(value)) {
				throw new Error(
					`Progress record ${index + 1} is not a progress event: ${JSON.stringify(value)?.slice(0, 200)}`,
				)
			}
			if (value.event === 'init' && value.version !== PROGRESS_VERSION) {
				throw new Error(
					`Progress record ${index + 1} follows format version ${value.version}; this reader reads version ${PROGRESS_VERSION}`,
				)
			}
			return value
		})
}

/**
 * Computes where the run one process wrote stands, from its last `init` line on.
 *
 * @param events - The lines one process wrote, in file order. Every line must carry the same `pid`;
 * lines of several processes read as one run and miscompute it, so pass a whole file to
 * `computeProgress`, which groups them first.
 * @param now - The wall-clock time of the reading, in milliseconds since the Unix epoch, which a
 * live run's elapsed time is measured to.
 * @returns The run, or `undefined` when no `init` line opens it.
 *
 * @example
 * ```ts
 * import { computeProgressRun } from '@orkestrel/test/server'
 *
 * computeProgressRun(
 * 	[{ event: 'init', version: 1, wall: 1_000, bail: 1, time: 0, pid: 7 }],
 * 	4_000,
 * )?.elapsed // 3000
 * ```
 */
export function computeProgressRun(
	events: readonly ProgressEvent[],
	now: number,
): ProgressRun | undefined {
	const begin = events.findLastIndex((event) => event.event === 'init')
	const init = events[begin]
	if (init?.event !== 'init') return undefined
	const own = events.slice(begin)
	const specifications = filterProgressEvents(own, 'start').flatMap((start) => start.specifications)
	const collections = filterProgressEvents(own, 'collected')
	const modules = filterProgressEvents(own, 'module')
	const cases = filterProgressEvents(own, 'case')
	const settled = cases.filter((entry) => entry.state !== 'pending')
	const cancel = filterProgressEvents(own, 'cancel').at(0)
	const end = filterProgressEvents(own, 'end').at(0)
	const clock = end?.time ?? now - init.wall + init.time
	const names = [
		...new Set([
			...specifications.map((entry) => entry.project),
			...collections.map((entry) => entry.project),
			...modules.map((entry) => entry.project),
			...cases.map((entry) => entry.project),
		]),
	]
	const projects = names.map((name): ProgressProject => {
		const results = cases.filter((entry) => entry.project === name)
		const collected = collections.filter((entry) => entry.project === name)
		const moduleErrors = modules
			.filter((entry) => entry.project === name)
			.reduce((total, entry) => total + (entry.errors?.length ?? 0), 0)
		return {
			name,
			planned: collected.reduce((total, entry) => total + entry.planned, 0),
			done: results.filter((entry) => entry.state !== 'pending').length,
			passed: results.filter((entry) => entry.state === 'passed').length,
			failed:
				results.filter((entry) => entry.state === 'failed').length +
				collected.filter((entry) => entry.errors.length > 0).length +
				moduleErrors,
			skipped: results.filter((entry) => entry.state === 'skipped').length,
			pending: results.filter((entry) => entry.state === 'pending').length,
			modules: specifications.filter((entry) => entry.project === name).length,
			collected: collected.length,
		}
	})
	const planned = projects.reduce((total, project) => total + project.planned, 0)
	const exact =
		specifications.length > 0 && projects.every((project) => project.collected >= project.modules)
	const first = settled.at(0)
	const span = first === undefined ? 0 : clock - (first.time - (first.duration ?? 0))
	const rate = settled.length > 0 && span > 0 ? (settled.length / span) * 60_000 : undefined
	const finished = new Set(cases.map((entry) => entry.id))
	const position = cancel === undefined ? -1 : own.indexOf(cancel)
	const trigger = own.find((event) => event.event === 'case' && event.state === 'failed')
	const failures = own
		.flatMap(
			(
				event,
				index,
			): ReadonlyArray<{
				readonly event: Extract<ProgressEvent, { readonly event: 'case' | 'collected' | 'module' }>
				readonly index: number
				readonly error: ProgressError | undefined
			}> => {
				if (event.event === 'case' && event.state === 'failed') {
					return [{ event, index, error: event.errors?.at(0) }]
				}
				if (event.event === 'collected' && event.errors.length > 0) {
					return [{ event, index, error: event.errors.at(0) }]
				}
				if (event.event === 'module' && event.errors !== undefined && event.errors.length > 0) {
					return event.errors.map((error) => ({ event, index, error }))
				}
				return []
			},
		)
		.map(({ event, index, error }, order): ProgressFailure => {
			// A collection or hook failure carries no timing, so only its order against the cancel decides.
			const ended =
				event.event === 'case'
					? (event.start ?? 0) + (event.duration ?? 0)
					: Number.NEGATIVE_INFINITY
			return {
				project: event.project,
				module: event.module,
				name: event.event === 'case' ? event.name : undefined,
				time: event.time,
				// Vitest can write the cancel before the result of the failure that caused it, so the
				// failures up to the bail setting are causes whatever their order against the cancel. Only
				// a failed case can trigger a bail, so under a bail the first failed case is a cause even
				// when collection failures came before it.
				relation:
					order === 0
						? 'first'
						: order < init.bail ||
							  (init.bail > 0 && event === trigger) ||
							  cancel === undefined ||
							  (index < position && ended <= cancel.wall)
							? 'later'
							: 'bail',
				error,
			}
		})
	return {
		pid: init.pid,
		wall: init.wall,
		state: end?.reason ?? 'live',
		bail: init.bail,
		elapsed: clock,
		done: settled.length,
		planned,
		exact,
		rate,
		remaining:
			end === undefined && exact && rate !== undefined
				? Math.max(0, ((planned - settled.length) / rate) * 60_000)
				: undefined,
		projects,
		running:
			end === undefined
				? filterProgressEvents(own, 'ready')
						.filter((ready) => !finished.has(ready.id))
						.map((ready) => ({
							project: ready.project,
							name: ready.name,
							duration: Math.max(0, clock - ready.time),
						}))
				: [],
		cancel: cancel === undefined ? undefined : { reason: cancel.reason, time: cancel.time },
		failures,
		overhead: end?.overhead,
		unhandled: end?.unhandled ?? [],
		spans: computeProgressSpans(own),
	}
}

/**
 * Compares two spans or drift entries by scope, project, module, and name.
 *
 * @remarks Scopes compare in `PROGRESS_SCOPES` order. Project, module, and name compare by UTF-16
 * code unit, an absent project or module as an empty string, so the order is the same under every
 * host locale.
 *
 * @param left - The first span or drift entry.
 * @param right - The second span or drift entry.
 * @returns A negative number when `left` sorts first, a positive number when `right` sorts first,
 * and `0` when both carry the same identity.
 *
 * @example
 * ```ts
 * import { compareProgressSpans } from '@orkestrel/test/server'
 *
 * compareProgressSpans(
 * 	{ scope: 'module', project: 'unit', module: 'a.test.ts', name: 'a.test.ts', duration: 5 },
 * 	{ scope: 'case', project: 'unit', module: 'a.test.ts', name: 'adds', duration: 9 },
 * ) < 0 // true
 * ```
 */
export function compareProgressSpans(
	left: ProgressSpan | ProgressDrift,
	right: ProgressSpan | ProgressDrift,
): number {
	const order = PROGRESS_SCOPES.indexOf(left.scope) - PROGRESS_SCOPES.indexOf(right.scope)
	if (order !== 0) return order
	const pairs: ReadonlyArray<readonly [string, string]> = [
		[left.project ?? '', right.project ?? ''],
		[left.module ?? '', right.module ?? ''],
		[left.name, right.name],
	]
	const orders = pairs.map(([first, second]) => (first < second ? -1 : first > second ? 1 : 0))
	return orders.find((value) => value !== 0) ?? 0
}

/**
 * Computes every finished span a run's progress lines record, slowest first.
 *
 * @param events - The lines of one run, in file order.
 * @returns One `stage` span per finished stage span line, one `project` span per project summing its
 * finished modules, one `module` span per finished module, one `hook` span per finished harness
 * span line, one `case` span per case result, and one `step` span per finished journey span line.
 * A line opening a span (`phase: 'start'`) and a line whose duration is absent, negative, or not
 * finite yield no span. Ties on duration sort by `compareProgressSpans`.
 *
 * @example
 * ```ts
 * import { computeProgressSpans } from '@orkestrel/test/server'
 *
 * computeProgressSpans([
 * 	{ event: 'module', project: 'unit', module: 'a.test.ts', state: 'passed', duration: 40, time: 50, pid: 7 },
 * ]).map((span) => `${span.scope} ${span.name} ${span.duration}`)
 * // ['project unit 40', 'module a.test.ts 40']
 * ```
 */
export function computeProgressSpans(events: readonly ProgressEvent[]): readonly ProgressSpan[] {
	const timed = events
		.flatMap((event): readonly ProgressSpan[] => {
			if (event.event === 'module') {
				return [
					{
						scope: 'module',
						project: event.project,
						module: event.module,
						name: event.module,
						duration: event.duration,
					},
				]
			}
			if (event.event === 'case') {
				return event.duration === undefined
					? []
					: [
							{
								scope: 'case',
								project: event.project,
								module: event.module,
								name: event.name,
								duration: event.duration,
							},
						]
			}
			if (event.event !== 'span' || event.duration === undefined) {
				return []
			}
			const located = { project: event.project, module: event.module, duration: event.duration }
			if (event.category === 'stage') {
				if (event.phase === 'start') return []
				return [
					{
						scope: 'stage',
						...located,
						name:
							event.detail === undefined || event.detail === ''
								? event.label
								: `${event.label} (${event.detail})`,
					},
				]
			}
			if (event.category === 'harness') {
				if (event.phase === 'start') return []
				return [
					{
						scope: 'hook',
						...located,
						name:
							event.detail === undefined || event.detail === '' || event.detail === event.module
								? event.label
								: `${event.label}: ${event.detail}`,
					},
				]
			}
			if (event.category === 'journey') {
				const step = event.step ?? event.label
				return [
					{
						scope: 'step',
						...located,
						name:
							event.phase === undefined || event.phase === '' ? step : `${event.phase}: ${step}`,
					},
				]
			}
			return []
		})
		.filter((span) => Number.isFinite(span.duration) && span.duration >= 0)
	const projects = [
		...Map.groupBy(
			timed.filter((span) => span.scope === 'module'),
			(span) => span.project ?? '',
		),
	]
		.map(([project, modules]): ProgressSpan => ({
			scope: 'project',
			project,
			module: undefined,
			name: project,
			duration: modules.reduce((total, span) => total + span.duration, 0),
		}))
		.filter((span) => Number.isFinite(span.duration))
	return [...timed, ...projects].toSorted((left, right) => {
		const order = right.duration - left.duration
		return order === 0 ? compareProgressSpans(left, right) : order
	})
}

/**
 * Computes where every run a progress file holds stands, one run per writing process.
 *
 * @param events - The file's lines, in file order, from any number of processes.
 * @param now - The wall-clock time of the reading, in milliseconds since the Unix epoch.
 * @returns One run per process id in first-seen order, each computed by `computeProgressRun` from
 * that process's lines alone. A process whose lines no `init` line opens contributes no run.
 * @remarks A `stage` span line whose process wrote no `init` line, such as a lane runner's, joins the
 * run whose `init` line most closely precedes it, or the last run when no `init` line precedes it.
 * It adds a span to that run and changes none of its other fields. A file with no `init` line
 * yields no run.
 *
 * @example
 * ```ts
 * import { computeProgress } from '@orkestrel/test/server'
 *
 * computeProgress(
 * 	[
 * 		{ event: 'init', version: 1, wall: 1_000, bail: 0, time: 0, pid: 7 },
 * 		{ event: 'init', version: 1, wall: 1_000, bail: 0, time: 0, pid: 8 },
 * 	],
 * 	4_000,
 * ).map((run) => [run.pid, run.elapsed]) // [[7, 3000], [8, 3000]]
 * ```
 */
export function computeProgress(
	events: readonly ProgressEvent[],
	now: number,
): readonly ProgressRun[] {
	const inits = events.flatMap((event, index) =>
		event.event === 'init' ? [{ pid: event.pid, index }] : [],
	)
	const last = inits.at(-1)
	if (last === undefined) return []
	const owners = new Set(inits.map((init) => init.pid))
	const orphans = events.flatMap((event, index): readonly ProgressSpanEvent[] =>
		event.event === 'span' && event.category === 'stage' && !owners.has(event.pid)
			? [{ ...event, pid: (inits.findLast((init) => init.index < index) ?? last).pid }]
			: [],
	)
	return [...new Set(events.map((event) => event.pid))].flatMap((pid) => {
		const run = computeProgressRun(
			[
				...events.filter((event) => event.pid === pid),
				...orphans.filter((event) => event.pid === pid),
			],
			now,
		)
		return run === undefined ? [] : [run]
	})
}

/**
 * Computes how each span identity's summed duration moved between two span lists.
 *
 * @param before - The earlier run's spans.
 * @param after - The later run's spans.
 * @returns One entry per identity (scope, project, module, and name) present in either list, its
 * durations summed within each list. An identity absent from one list carries `undefined` on that
 * side and no `delta` or `ratio`; an identity whose earlier duration is `0` carries no `ratio`.
 * Entries sort by `delta`, else by the later duration, else by the negated earlier duration,
 * largest first; ties sort by `compareProgressSpans`.
 *
 * @example
 * ```ts
 * import { computeProgressDrift } from '@orkestrel/test/server'
 *
 * computeProgressDrift(
 * 	[{ scope: 'case', project: 'unit', module: 'a.test.ts', name: 'adds', duration: 20 }],
 * 	[{ scope: 'case', project: 'unit', module: 'a.test.ts', name: 'adds', duration: 50 }],
 * ).map((entry) => [entry.delta, entry.ratio]) // [[30, 2.5]]
 * ```
 */
export function computeProgressDrift(
	before: readonly ProgressSpan[],
	after: readonly ProgressSpan[],
): readonly ProgressDrift[] {
	const groups = Map.groupBy(
		[
			...before.map((span) => ({ span, later: false })),
			...after.map((span) => ({ span, later: true })),
		],
		({ span }) => JSON.stringify([span.scope, span.project ?? '', span.module ?? '', span.name]),
	)
	return [...groups.values()]
		.flatMap((entries): readonly ProgressDrift[] => {
			const identity = entries.at(0)?.span
			if (identity === undefined) return []
			const earlier = entries.filter((entry) => !entry.later)
			const later = entries.filter((entry) => entry.later)
			const first =
				earlier.length === 0
					? undefined
					: earlier.reduce((total, entry) => total + entry.span.duration, 0)
			const second =
				later.length === 0
					? undefined
					: later.reduce((total, entry) => total + entry.span.duration, 0)
			return [
				{
					scope: identity.scope,
					project: identity.project,
					module: identity.module,
					name: identity.name,
					before: first,
					after: second,
					delta: first !== undefined && second !== undefined ? second - first : undefined,
					ratio:
						first !== undefined && second !== undefined && first > 0 ? second / first : undefined,
				},
			]
		})
		.toSorted((left, right) => {
			const order =
				(right.delta ?? right.after ?? -(right.before ?? 0)) -
				(left.delta ?? left.after ?? -(left.before ?? 0))
			return order === 0 ? compareProgressSpans(left, right) : order
		})
}

/**
 * Reads where every run a progress file holds stands, live or finished.
 *
 * @param path - The progress file.
 * @param now - The wall-clock time of the reading. Default: `Date.now()`.
 * @returns One run per writing process.
 * @throws Thrown when the host refuses to read the file, or when a complete line is not a progress
 * event of this format version.
 * @remarks Reads the file once, up to its length at open, decodes complete lines only, holds no
 * timer, and writes nothing.
 *
 * @example
 * ```ts
 * import { readProgress } from '@orkestrel/test/server'
 *
 * const [run] = readProgress('tmp/runs/journey.progress.jsonl')
 * run?.state // 'live' while the run writes, then its end reason
 * ```
 */
export function readProgress(path: string, now: number = Date.now()): readonly ProgressRun[] {
	return computeProgress(extractProgressEvents(readFileSnapshot(path).toString('utf8')), now)
}

/**
 * Renders a duration as whole minutes and seconds.
 *
 * @param milliseconds - The duration. A negative or non-finite duration renders as zero.
 * @returns The duration as `<minutes>m<seconds>s`, the seconds padded to two digits.
 *
 * @example
 * ```ts
 * import { renderDuration } from '@orkestrel/test/server'
 *
 * renderDuration(65_400) // '1m05s'
 * renderDuration(Number.NaN) // '0m00s'
 * ```
 */
export function renderDuration(milliseconds: number): string {
	const seconds = Number.isFinite(milliseconds) ? Math.max(0, Math.floor(milliseconds / 1000)) : 0
	return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`
}

/**
 * Resolves the effective terminal display mode from an explicit mode, stream capability, and
 * environment variables.
 *
 * @param mode - The requested display mode, or `undefined` for `'auto'`.
 * @param stream - The output stream target.
 * @param environment - The environment record checked for `CI` and `TERM`.
 * @returns `'tty'`, `'line'`, or `'silent'`.
 *
 * @example
 * ```ts
 * import { resolveProgressMode } from '@orkestrel/test/server'
 *
 * resolveProgressMode('auto', { isTTY: true, write: () => true }, {}) // 'tty'
 * resolveProgressMode('auto', { isTTY: true, write: () => true }, { CI: 'true' }) // 'line'
 * ```
 */
export function resolveProgressMode(
	mode: ProgressDisplayMode | undefined,
	stream: ProgressStreamInterface,
	environment: Readonly<Record<string, string | undefined>>,
): Exclude<ProgressDisplayMode, 'auto'> {
	if (mode === 'silent' || mode === 'tty' || mode === 'line') return mode
	return stream.isTTY === true && environment.CI === undefined && environment.TERM !== 'dumb'
		? 'tty'
		: 'line'
}

/**
 * Resolves the deduplicated NDJSON progress output paths in primary-first order from reporter
 * options, Vitest `outputFile`, and `ORKESTREL_PROGRESS_FILE`.
 *
 * @param root - The workspace or Vitest root directory used to resolve relative paths.
 * @param output - The Vitest `outputFile` string or record, read for its `progress` entry when it is a plain record.
 * @param options - Optional reporter configuration providing `file` and `environment`.
 * @returns The resolved absolute output paths in primary-first order, deduplicated when two sources
 * name the same destination.
 * @remarks The primary destination is the first non-empty string among `options.file` and
 * `output.progress`. When `options.environment` (default: `process.env`) has an own
 * `ORKESTREL_PROGRESS_FILE` property, that value is used without falling back to differently cased
 * keys; otherwise the first entry matching `orkestrel_progress_file` case-insensitively is read.
 * Empty strings count as absent. Two resolved paths deduplicate when their strings match, when
 * both exist on disk with identical `statSync` `(dev, ino)` pairs, or when canonicalizing each
 * path's nearest existing ancestor directory with `realpathSync.native` and re-appending any
 * non-existent tail segments yields identical paths. On `process.platform === 'win32'`, leading
 * `\\?\` drive prefixes are stripped before ancestor canonicalization while preserving the
 * caller-resolved paths in the returned array, tail segments are compared case-insensitively when
 * both canonicalized ancestors match, and normalized paths are compared case-insensitively when
 * neither path has an existing ancestor on disk because Windows filenames and drive letters are
 * platform-defined as case-insensitive.
 *
 * @example
 * ```ts
 * import { resolveProgressPaths } from '@orkestrel/test/server'
 *
 * resolveProgressPaths(
 * 	'/work',
 * 	{ progress: 'tmp/a.jsonl' },
 * 	{ environment: { ORKESTREL_PROGRESS_FILE: 'tmp/b.jsonl' } },
 * ) // ['/work/tmp/a.jsonl', '/work/tmp/b.jsonl']
 * ```
 */
export function resolveProgressPaths(
	root: string,
	output: string | Readonly<Record<string, string | undefined>> | undefined,
	options?: ProgressReporterOptions,
): readonly string[] {
	const outputProgress = isRecord(output) ? output.progress : undefined
	const primaryCandidate =
		isString(options?.file) && options.file !== ''
			? options.file
			: isString(outputProgress) && outputProgress !== ''
				? outputProgress
				: undefined
	const environment = options?.environment ?? process.env
	const rawEnvironment = Object.hasOwn(environment, 'ORKESTREL_PROGRESS_FILE')
		? environment.ORKESTREL_PROGRESS_FILE
		: Object.entries(environment).find(
				([key]) => key.toLowerCase() === 'orkestrel_progress_file',
			)?.[1]
	const environmentCandidate =
		isString(rawEnvironment) && rawEnvironment !== '' ? rawEnvironment : undefined
	const primaryPath = primaryCandidate === undefined ? undefined : resolve(root, primaryCandidate)
	const environmentPath =
		environmentCandidate === undefined ? undefined : resolve(root, environmentCandidate)
	if (primaryPath === undefined) return environmentPath === undefined ? [] : [environmentPath]
	if (environmentPath === undefined || primaryPath === environmentPath) return [primaryPath]

	const primaryStat = attempt(() => statSync(primaryPath, { bigint: true }))
	const environmentStat = attempt(() => statSync(environmentPath, { bigint: true }))
	if (primaryStat.success && environmentStat.success) {
		return primaryStat.value.dev === environmentStat.value.dev &&
			primaryStat.value.ino === environmentStat.value.ino
			? [primaryPath]
			: [primaryPath, environmentPath]
	}

	const [primaryCanonical, environmentCanonical] = [primaryPath, environmentPath].map((target) => {
		const normalized =
			process.platform === 'win32' ? target.replace(/^\\\\\?\\([A-Za-z]:\\)/u, '$1') : target
		const parsed = parse(normalized)
		const tailText = normalized.slice(parsed.root.length)
		const segments = tailText === '' ? [] : tailText.split(sep).filter((segment) => segment !== '')
		for (const offset of Array.from({ length: segments.length + 1 }).keys()) {
			const depth = segments.length - offset
			const directory = depth === 0 ? parsed.root : join(parsed.root, ...segments.slice(0, depth))
			const status = attempt(() => statSync(directory))
			if (!status.success || !status.value.isDirectory()) continue
			const real = attempt(() => realpathSync.native(directory))
			if (!real.success) continue
			const tail = segments.slice(depth)
			return {
				ancestor: real.value,
				tail,
				path: join(real.value, ...tail),
			}
		}
		return { ancestor: undefined, tail: segments, path: normalized }
	})
	if (primaryCanonical === undefined || environmentCanonical === undefined) {
		return [primaryPath, environmentPath]
	}
	if (primaryCanonical.path === environmentCanonical.path) return [primaryPath]
	if (process.platform === 'win32') {
		const sameAncestor =
			primaryCanonical.ancestor !== undefined &&
			primaryCanonical.ancestor === environmentCanonical.ancestor &&
			primaryCanonical.tail.length === environmentCanonical.tail.length &&
			primaryCanonical.tail.every(
				(segment, index) =>
					segment.toLowerCase() === environmentCanonical.tail[index]?.toLowerCase(),
			)
		const sameMissingRoot =
			primaryCanonical.ancestor === undefined &&
			environmentCanonical.ancestor === undefined &&
			primaryCanonical.path.toLowerCase() === environmentCanonical.path.toLowerCase()
		if (sameAncestor || sameMissingRoot) return [primaryPath]
	}
	return [primaryPath, environmentPath]
}

/**
 * Strips terminal control sequences and redacts bearer tokens, URL credentials, and common secret
 * assignments from progress output text.
 *
 * @param text - The raw text to sanitize.
 * @returns Plain sanitized text safe for logs and terminal output.
 *
 * @example
 * ```ts
 * import { redactProgressText } from '@orkestrel/test/server'
 *
 * redactProgressText('Authorization: Bearer secret-token') // 'Authorization: Bearer [REDACTED]'
 * ```
 */
export function redactProgressText(text: string): string {
	return stripControls(strip(text))
		.replaceAll('\r\n', '\n')
		.replaceAll('\r', ' ')
		.replaceAll(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/giu, '$1 [REDACTED]')
		.replaceAll(/(https?:\/\/)([^/\s:@]+):([^@\s/]+)@/giu, '$1[REDACTED]:[REDACTED]@')
		.replaceAll(
			/(\b(?:api[-_]?key|auth[-_]?token|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|passwd|secret|token|authorization)\s*[:=]\s*)(?!(?:Bearer|Basic)\b)(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu,
			'$1[REDACTED]',
		)
		.replaceAll(
			/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|npm_[A-Za-z0-9]{12,})\b/gu,
			'[REDACTED]',
		)
}

/**
 * Strips `PROGRESS_TRACE_PREFIX` lines from a Vitest console payload while keeping ordinary user lines.
 *
 * @param log - The raw console payload delivered to Vitest's `onConsoleLog` hook.
 * @returns The remaining non-trace text, or `undefined` when only trace lines or empty trailing separators remain.
 *
 * @example
 * ```ts
 * import { filterProgressConsole } from '@orkestrel/test/server'
 *
 * filterProgressConsole('\u0000orkestrel:trace:{"category":"journey","label":"start","time":0}\n') // undefined
 * filterProgressConsole('hello\n\u0000orkestrel:trace:{"category":"journey","label":"start","time":0}\nworld') // 'hello\nworld'
 * ```
 */
export function filterProgressConsole(log: string): string | undefined {
	const lines = log.split(/\r?\n/u)
	if (!lines.some((line) => line.startsWith(PROGRESS_TRACE_PREFIX))) return log
	const kept = lines.filter((line) => !line.startsWith(PROGRESS_TRACE_PREFIX))
	if (kept.every((line) => line.length === 0)) return undefined
	return kept.join('\n')
}

/**
 * Wraps an optional Vitest `onConsoleLog` handler so browser trace frames are stripped and suppressed.
 *
 * @param previous - Optional caller `onConsoleLog` handler consulted with any remaining non-trace text.
 * @returns A branded console filter compatible with Vitest's `config.onConsoleLog` hook.
 *
 * @example
 * ```ts
 * import { wrapProgressConsole } from '@orkestrel/test/server'
 *
 * const filter = wrapProgressConsole()
 * filter('\u0000orkestrel:trace:{"category":"journey","label":"start","time":0}', 'stdout', undefined) // false
 * ```
 */
export function wrapProgressConsole(previous?: ProgressConsoleFilter): ProgressConsoleFilter {
	return Object.defineProperty(
		(
			log: string,
			type: 'stdout' | 'stderr',
			entity: TestModule | TestCase | TestSuite | undefined,
		) => {
			const filtered = filterProgressConsole(log)
			if (filtered === undefined) return false
			return previous?.(filtered, type, entity)
		},
		PROGRESS_CONSOLE_BRAND,
		{ value: true },
	)
}

/**
 * Installs the branded trace-suppressing `onConsoleLog` filter onto a Vitest configuration once.
 *
 * @param config - The Vitest configuration object carrying `onConsoleLog`.
 *
 * @example
 * ```ts
 * import { installProgressConsole } from '@orkestrel/test/server'
 *
 * const config: { onConsoleLog?: () => boolean } = {}
 * installProgressConsole(config)
 * ```
 */
export function installProgressConsole(config: { onConsoleLog?: ProgressConsoleFilter }): void {
	const existing = config.onConsoleLog
	if (existing !== undefined && Object.hasOwn(existing, PROGRESS_CONSOLE_BRAND)) return
	config.onConsoleLog = wrapProgressConsole(existing)
}

/**
 * Renders one immediate failure diagnostic block with relation label, error location, buffered
 * console lines, and recent journey steps.
 *
 * @param failure - The failure record to render.
 * @param options - Optional buffered console lines, recent journey steps, and styling toggle.
 * @returns The formatted diagnostic block without a trailing newline.
 *
 * @example
 * ```ts
 * import { renderProgressFailure } from '@orkestrel/test/server'
 *
 * renderProgressFailure({
 * 	project: 'unit',
 * 	module: 'a.test.ts',
 * 	name: 'fails',
 * 	time: 1_000,
 * 	relation: 'first',
 * 	error: { message: 'Error: boom', location: 'a.test.ts:1:1' },
 * })
 * ```
 */
export function renderProgressFailure(
	failure: ProgressFailure,
	options?: ProgressFailureOptions,
): string {
	const styler = createStyler({ enabled: options?.styled === true })
	const label = styler.red.bold(PROGRESS_LABELS[failure.relation])
	const project = redactProgressText(failure.project).replaceAll(/\n+/gu, ' ')
	const rawTarget =
		failure.name === undefined ? failure.module : `${failure.module} > ${failure.name}`
	const target = redactProgressText(rawTarget).replaceAll(/\n+/gu, ' ')
	const lines = [
		`  ${label} ${renderDuration(failure.time)}  [${project}] ${target}`,
		...(failure.error === undefined
			? ['    (no error recorded)']
			: [
					`    ${redactProgressText(failure.error.message).replaceAll(/\n+/gu, ' ')}`,
					...(failure.error.location === undefined
						? []
						: [`    at ${redactProgressText(failure.error.location).replaceAll(/\n+/gu, ' ')}`]),
					...(failure.error.cause === undefined
						? []
						: [
								`    caused by: ${redactProgressText(failure.error.cause).replaceAll(/\r?\n+/gu, ' ')}`,
							]),
					...(failure.error.diff === undefined
						? []
						: failure.error.diff
								.split('\n')
								.map((line) => `    ${redactProgressText(line).replaceAll(/\r/gu, '')}`)),
				]),
		...(options?.steps !== undefined && options.steps.length > 0
			? [
					'    steps:',
					...options.steps.map(
						(step) => `      ${redactProgressText(step).replaceAll(/\n+/gu, ' ')}`,
					),
				]
			: []),
		...(options?.console !== undefined && options.console.length > 0
			? [
					'    console:',
					...options.console.map(
						(line) => `      ${redactProgressText(line).replaceAll(/\n+/gu, ' ')}`,
					),
				]
			: []),
	]
	return lines.join('\n')
}

/**
 * Renders one periodic heartbeat pulse line from a live progress snapshot.
 *
 * @param heartbeat - The heartbeat counts and slowest active label.
 * @param options - Optional active hook and recent journey step context.
 * @returns A single plain ASCII line without a trailing newline.
 *
 * @example
 * ```ts
 * import { renderProgressPulse } from '@orkestrel/test/server'
 *
 * renderProgressPulse({
 * 	event: 'heartbeat',
 * 	done: 3,
 * 	planned: 10,
 * 	passed: 3,
 * 	failed: 0,
 * 	active: 1,
 * 	slowest: 'saves form',
 * 	time: 10_000,
 * 	pid: 1,
 * })
 * ```
 */
export function renderProgressPulse(
	heartbeat: ProgressHeartbeatEvent,
	options?: ProgressPulseOptions,
): string {
	const parts = [
		`[${renderDuration(heartbeat.time)}]`,
		`${heartbeat.done}/${heartbeat.planned} done`,
		`(${heartbeat.passed} passed, ${heartbeat.failed} failed, ${heartbeat.active} active)`,
	]
	if (heartbeat.slowest !== undefined) {
		parts.push(`slowest: ${redactProgressText(heartbeat.slowest).replaceAll(/\n+/gu, ' ')}`)
	}
	if (options?.hook !== undefined) {
		parts.push(`hook: ${redactProgressText(options.hook).replaceAll(/\n+/gu, ' ')}`)
	}
	if (options?.step !== undefined) {
		parts.push(`step: ${redactProgressText(options.step).replaceAll(/\n+/gu, ' ')}`)
	}
	return parts.join(' | ')
}

/**
 * Renders the final summary line for a completed or live progress run, including reporter overhead.
 *
 * @param run - The progress run summary to format.
 * @param options - Optional styling toggle.
 * @returns The formatted summary text without a trailing newline.
 *
 * @example
 * ```ts
 * import { renderProgressSummary } from '@orkestrel/test/server'
 *
 * renderProgressSummary({
 * 	pid: 1,
 * 	wall: 1_000,
 * 	state: 'passed',
 * 	bail: 0,
 * 	elapsed: 2_000,
 * 	done: 2,
 * 	planned: 2,
 * 	exact: true,
 * 	rate: 60,
 * 	remaining: undefined,
 * 	projects: [],
 * 	running: [],
 * 	cancel: undefined,
 * 	failures: [],
 * 	overhead: 1.5,
 * 	unhandled: [],
 * 	spans: [],
 * })
 * ```
 */
export function renderProgressSummary(run: ProgressRun, options?: ProgressSummaryOptions): string {
	const styler = createStyler({ enabled: options?.styled === true })
	const rawState = run.state.toUpperCase()
	const state =
		run.state === 'passed'
			? styler.green.bold(rawState)
			: run.state === 'failed' || run.state === 'interrupted'
				? styler.red.bold(rawState)
				: styler.cyan.bold(rawState)
	const passed = run.projects.reduce((total, project) => total + project.passed, 0)
	const failed = run.projects.reduce((total, project) => total + project.failed, 0)
	const skipped = run.projects.reduce((total, project) => total + project.skipped, 0)
	const overhead = run.overhead === undefined ? '' : ` (overhead ${run.overhead} ms)`
	return `${state} ${run.done}/${run.planned} (${passed} passed, ${failed} failed, ${skipped} skipped) in ${renderDuration(run.elapsed)}${overhead}`
}

/**
 * Renders progress runs as the text a person reads mid-run.
 *
 * @param runs - The runs to render.
 * @returns One block per run: a summary line with done against planned cases, elapsed time, rate, and
 * estimate; a line per project; the running cases; the cancel; each failure labelled `FIRST`,
 * `AFTER-BAIL`, or `FAILED` under its module and case, or its module alone for a collection or
 * post-collection hook failure, with its first message line and location; each unhandled error; and,
 * after the end, the reporter's overhead.
 *
 * @example
 * ```ts
 * import { readProgress, renderProgress } from '@orkestrel/test/server'
 *
 * renderProgress(readProgress('tmp/runs/journey.progress.jsonl'))
 * // 'run 37252 interrupted bail=1: 52/52 cases, elapsed 0m51s, rate 61.2/min, ETA -\n…'
 * ```
 */
export function renderProgress(runs: readonly ProgressRun[]): string {
	return runs
		.map((run) => {
			const width = Math.max(0, ...run.projects.map((project) => project.name.length))
			return [
				`run ${run.pid} ${run.state} ${run.bail === 0 ? 'full' : `bail=${run.bail}`}: ${run.done}/${run.planned}${run.exact ? '' : '+'} cases, elapsed ${renderDuration(run.elapsed)}, rate ${run.rate === undefined ? '-' : `${run.rate.toFixed(1)}/min`}, ETA ${run.remaining === undefined ? '-' : renderDuration(run.remaining)}`,
				...run.projects.map(
					(project) =>
						`  ${project.name.padEnd(width)}  ${project.done}/${project.planned}  passed ${project.passed} failed ${project.failed} skipped ${project.skipped}${project.pending > 0 ? ` pending ${project.pending}` : ''}${project.collected < project.modules ? `  (${project.collected}/${project.modules} modules collected)` : ''}`,
				),
				...run.running.map(
					(entry) =>
						`  running ${renderDuration(entry.duration)}  [${entry.project}] ${entry.name}`,
				),
				...(run.cancel === undefined
					? []
					: [`  cancelled (${run.cancel.reason}) at ${renderDuration(run.cancel.time)}`]),
				...[
					...run.failures.map((failure) => ({
						heading: `  ${PROGRESS_LABELS[failure.relation]} ${renderDuration(failure.time)}  [${failure.project}] ${failure.name === undefined ? failure.module : `${failure.module} > ${failure.name}`}`,
						error: failure.error,
					})),
					...run.unhandled.map((error) => ({ heading: '  UNHANDLED', error })),
				].flatMap(({ heading, error }) => [
					heading,
					...(error === undefined
						? ['    (no error recorded)']
						: [
								`    ${error.message}`,
								...(error.location === undefined ? [] : [`    at ${error.location}`]),
							]),
				]),
				...(run.overhead === undefined ? [] : [`  reporter overhead ${run.overhead} ms`]),
			].join('\n')
		})
		.join('\n')
}

/**
 * Filters spans or drift entries to the scopes an options object names.
 *
 * @param entries - The spans or drift entries to filter.
 * @param options - The options whose `scopes` list keeps entries. Default: every scope.
 * @returns The entries whose `scope` the options list, in order.
 *
 * @example
 * ```ts
 * import { filterProgressScopes } from '@orkestrel/test/server'
 *
 * filterProgressScopes(
 * 	[
 * 		{ scope: 'module', project: 'unit', module: 'a.test.ts', name: 'a.test.ts', duration: 5 },
 * 		{ scope: 'case', project: 'unit', module: 'a.test.ts', name: 'adds', duration: 4 },
 * 	],
 * 	{ scopes: ['case'] },
 * ).length // 1
 * ```
 */
export function filterProgressScopes<TEntry extends ProgressSpan | ProgressDrift>(
	entries: readonly TEntry[],
	options?: ProgressSpanOptions,
): readonly TEntry[] {
	const scopes = options?.scopes
	return scopes === undefined
		? [...entries]
		: entries.filter((entry) => scopes.includes(entry.scope))
}

/**
 * Resolves how many span or drift entries a rendering shows.
 *
 * @param options - The options whose `limit` caps the entries.
 * @returns `PROGRESS_SPAN_LIMIT` when `limit` is absent or not finite, otherwise `limit` rounded down
 * and raised to `0`.
 *
 * @example
 * ```ts
 * import { resolveProgressLimit } from '@orkestrel/test/server'
 *
 * resolveProgressLimit() // 20
 * resolveProgressLimit({ limit: 2.7 }) // 2
 * resolveProgressLimit({ limit: -3 }) // 0
 * ```
 */
export function resolveProgressLimit(options?: ProgressSpanOptions): number {
	const limit = options?.limit
	return limit === undefined || !Number.isFinite(limit)
		? PROGRESS_SPAN_LIMIT
		: Math.max(0, Math.floor(limit))
}

/**
 * Renders the redacted project, module, and name of a span or drift entry.
 *
 * @param entry - The span or drift entry.
 * @returns `[project] module :: name`, omitting the project tag when the project is unknown and the
 * module when it is unknown or the entry is a `module` span, with secrets redacted and line breaks
 * replaced by spaces.
 *
 * @example
 * ```ts
 * import { renderProgressIdentity } from '@orkestrel/test/server'
 *
 * renderProgressIdentity({
 * 	scope: 'case',
 * 	project: 'unit',
 * 	module: 'a.test.ts',
 * 	name: 'adds',
 * 	duration: 4,
 * }) // '[unit] a.test.ts :: adds'
 * ```
 */
export function renderProgressIdentity(entry: ProgressSpan | ProgressDrift): string {
	const project =
		entry.project === undefined
			? ''
			: `[${redactProgressText(entry.project).replaceAll(/\n+/gu, ' ')}] `
	const module =
		entry.module === undefined || entry.scope === 'module'
			? ''
			: `${redactProgressText(entry.module).replaceAll(/\n+/gu, ' ')} :: `
	return `${project}${module}${redactProgressText(entry.name).replaceAll(/\n+/gu, ' ')}`
}

/**
 * Renders each run's finished spans with each span's share of the run's elapsed time.
 *
 * @param runs - The runs whose spans to render.
 * @param options - The scopes to keep and the entries to show per run. Default: every scope and
 * `PROGRESS_SPAN_LIMIT` entries.
 * @returns One block per run: a header naming the run, its state, its elapsed milliseconds, and the
 * shown against the kept span count, then one line per shown span, or `(no spans)` when none shows.
 *
 * @example
 * ```ts
 * import { readProgress, renderProgressSpans } from '@orkestrel/test/server'
 *
 * renderProgressSpans(readProgress('tmp/runs/journey.progress.jsonl'), { scopes: ['module'], limit: 5 })
 * // 'run 37252 passed elapsed=51000ms spans=5/42\n  module 9000ms (17.6%) [unit] tests/a.test.ts\n…'
 * ```
 */
export function renderProgressSpans(
	runs: readonly ProgressRun[],
	options?: ProgressSpanOptions,
): string {
	const limit = resolveProgressLimit(options)
	return runs
		.map((run) => {
			const filtered = filterProgressScopes(run.spans, options)
			const shown = filtered.slice(0, limit)
			return [
				`run ${run.pid} ${run.state} elapsed=${run.elapsed}ms spans=${shown.length}/${filtered.length}`,
				...(shown.length === 0
					? ['  (no spans)']
					: shown.map(
							(span) =>
								`  ${span.scope} ${span.duration}ms (${run.elapsed > 0 ? `${((span.duration / run.elapsed) * 100).toFixed(1)}%` : '-'}) ${renderProgressIdentity(span)}`,
						)),
			].join('\n')
		})
		.join('\n')
}

/**
 * Renders drift entries with both durations, their difference, and their ratio.
 *
 * @param entries - The drift entries, in the order to render.
 * @param options - The scopes to keep and the entries to show. Default: every scope and
 * `PROGRESS_SPAN_LIMIT` entries.
 * @returns A header with the shown against the kept entry count, then one line per shown entry, or
 * `(no spans)` when none shows. An absent side, difference, or ratio renders as `-`.
 *
 * @example
 * ```ts
 * import { renderProgressDrift } from '@orkestrel/test/server'
 *
 * renderProgressDrift([
 * 	{
 * 		scope: 'case',
 * 		project: 'unit',
 * 		module: 'a.test.ts',
 * 		name: 'adds',
 * 		before: 20,
 * 		after: 50,
 * 		delta: 30,
 * 		ratio: 2.5,
 * 	},
 * ]) // 'drift 1/1\n  case 20ms -> 50ms (+30ms, 2.50x) [unit] a.test.ts :: adds'
 * ```
 */
export function renderProgressDrift(
	entries: readonly ProgressDrift[],
	options?: ProgressSpanOptions,
): string {
	const filtered = filterProgressScopes(entries, options)
	const shown = filtered.slice(0, resolveProgressLimit(options))
	return [
		`drift ${shown.length}/${filtered.length}`,
		...(shown.length === 0
			? ['  (no spans)']
			: shown.map(
					(entry) =>
						`  ${entry.scope} ${entry.before === undefined ? '-' : `${entry.before}ms`} -> ${entry.after === undefined ? '-' : `${entry.after}ms`} (${entry.delta === undefined ? '-' : `${entry.delta >= 0 ? '+' : ''}${entry.delta}ms`}, ${entry.ratio === undefined ? '-' : `${entry.ratio.toFixed(2)}x`}) ${renderProgressIdentity(entry)}`,
				)),
	].join('\n')
}

/**
 * Executes a Node script file synchronously under the current runtime binary and returns its exit metadata and decoded output.
 *
 * @param path - The script path executed as Node's entry file.
 * @param options - Optional working directory, script arguments, environment variables, stdin text, and timeout in milliseconds.
 * @returns The frozen exit status, terminating signal, `stdout`, `stderr`, and combined `output`.
 * @throws An `Error` when `options.timeout` is invalid per {@link checkBounds}, or the spawn error when Node fails to start the child.
 * @example
 * ```ts
 * import { createScratch, executeNodeScript } from '@orkestrel/test/server'
 *
 * const scratch = createScratch({ files: { 'echo.mjs': "console.log('ready')" } })
 * try {
 * 	executeNodeScript('echo.mjs', { directory: scratch.path }).output.trim() // 'ready'
 * } finally {
 * 	scratch.destroy()
 * }
 * ```
 */
export function executeNodeScript(path: string, options?: NodeScriptOptions): NodeScriptResult {
	if (options?.timeout !== undefined) checkBounds('Script', options.timeout, 0)
	const result = spawnSync(process.execPath, [path, ...(options?.arguments ?? [])], {
		cwd: options?.directory,
		env: options?.environment,
		input: options?.input,
		timeout: options?.timeout,
		encoding: 'utf8',
		windowsHide: true,
	})
	if (result.error !== undefined) throw result.error
	const stdout = result.stdout ?? ''
	const stderr = result.stderr ?? ''
	return Object.freeze({
		status: result.status ?? undefined,
		signal: result.signal ?? undefined,
		stdout,
		stderr,
		output: `${stdout}${stderr}`,
	})
}

/**
 * Writes a contained Node probe script inside `directory`, runs it synchronously, and returns its trimmed combined output.
 *
 * @param directory - The absolute root directory containing the written probe file and serving as working directory.
 * @param target - The relative or absolute script path below `directory`.
 * @param source - The UTF-8 JavaScript or TypeScript source written before execution.
 * @param options - Optional script arguments, environment variables, stdin text, and timeout in milliseconds.
 * @returns The trimmed combined stdout and stderr produced by the exiting script.
 * @throws An `Error` when `target` resolves outside `directory`, spawning fails, or the script exits with a non-zero or signal status.
 * @example
 * ```ts
 * import { createScratch, executeNodeProbe } from '@orkestrel/test/server'
 *
 * const scratch = createScratch()
 * try {
 * 	executeNodeProbe(scratch.path, 'probe.mjs', "console.log('42')") // '42'
 * } finally {
 * 	scratch.destroy()
 * }
 * ```
 */
export function executeNodeProbe(
	directory: string,
	target: string,
	source: string,
	options?: Omit<NodeScriptOptions, 'directory'>,
): string {
	const path = requireContained(directory, target)
	mkdirSync(dirname(path), { recursive: true })
	writeFileSync(path, source, 'utf8')
	const result = executeNodeScript(path, { ...options, directory })
	const output = result.output.trim()
	if (result.status !== 0) {
		throw new Error(
			`Node probe '${target}' exited with ${result.status === undefined ? String(result.signal) : String(result.status)}: ${output}`,
		)
	}
	return output
}

/**
 * Sends `SIGKILL` to a positive integer process id during cleanup without failing when the process has already exited.
 *
 * @param pid - The target process identifier, or `undefined` / non-positive when no process was started.
 * @example
 * ```ts
 * import { terminatePid } from '@orkestrel/test/server'
 *
 * terminatePid(undefined)
 * ```
 */
export function terminatePid(pid: number | undefined): void {
	if (isInteger(pid) && pid > 0) holds(() => process.kill(pid, 'SIGKILL'))
}

/**
 * Force-kills a child process handle with `SIGKILL` and awaits its `exit` event when it has not exited already.
 *
 * @param child - The child process handle to inspect, signal, and wait on.
 * @param timeout - The maximum wait in milliseconds after signalling; defaults to `5_000`.
 * @returns A promise resolving after the handle has exited or settling immediately when `exitCode` or `signalCode` is already set.
 * @throws An `Error` when `timeout` is invalid per {@link checkBounds}, or when `exit` does not fire within `timeout` milliseconds.
 * @example
 * ```ts
 * import { spawn } from 'node:child_process'
 * import { terminateChild } from '@orkestrel/test/server'
 *
 * const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
 * await terminateChild(child)
 * ```
 */
export async function terminateChild(child: ChildHandle, timeout = 5_000): Promise<void> {
	checkBounds('Terminate', timeout, 0)
	if (child.exitCode !== null || child.signalCode !== null) return
	const exited = Promise.withResolvers<void>()
	const expiry = Promise.withResolvers<never>()
	child.once('exit', exited.resolve)
	const timer = setTimeout(() => {
		expiry.reject(new Error(`Child process did not exit within ${timeout}ms`))
	}, timeout)
	try {
		holds(() => child.kill('SIGKILL'))
		if (child.exitCode !== null || child.signalCode !== null) return
		await Promise.race([exited.promise, expiry.promise])
	} finally {
		clearTimeout(timer)
		child.off('exit', exited.resolve)
	}
}

/**
 * Reads the host's load as each logical processor's busy and total milliseconds since boot, plus free, total, and this process's resident memory in bytes, and this process's own user and system processor milliseconds in `own`.
 *
 * @returns A frozen snapshot of the host's processor times, memory, and own processor time.
 * @example
 * ```ts
 * import { readHostLoad } from '@orkestrel/test/server'
 *
 * const load = readHostLoad()
 * load.processors.length > 0 // true
 * load.own >= 0 // true, this process's own processor milliseconds
 * ```
 */
export function readHostLoad(): HostLoad {
	const usage = process.cpuUsage()
	const processors = cpus().map(({ times }): readonly [number, number] => {
		const total = times.user + times.nice + times.sys + times.idle + times.irq
		return Object.freeze([total - times.idle, total])
	})
	return Object.freeze({
		processors: Object.freeze(processors),
		free: freemem(),
		total: totalmem(),
		resident: process.memoryUsage().rss,
		own: (usage.user + usage.system) / 1000,
	})
}

/**
 * Computes the share of processor time other processes on the host spent busy between two load readings, excluding this process's own processor milliseconds (`own`) from the busy time.
 *
 * @param before - The earlier reading.
 * @param after - The later reading.
 * @returns The other-host busy share from 0 to 1, or `NaN` when no processor time elapsed between the readings.
 * @example
 * ```ts
 * import { computeHostBusy, readHostLoad } from '@orkestrel/test/server'
 *
 * const before = readHostLoad()
 * const share = computeHostBusy(before, readHostLoad()) // the other-host busy share in [0, 1], or NaN when no time elapsed
 * ```
 */
export function computeHostBusy(before: HostLoad, after: HostLoad): number {
	const busy = after.processors.reduce(
		(sum, [spent], index) => sum + spent - (before.processors[index]?.[0] ?? spent),
		0,
	)
	const total = after.processors.reduce(
		(sum, [, all], index) => sum + all - (before.processors[index]?.[1] ?? all),
		0,
	)
	const own = Math.max(0, after.own - before.own)
	return total > 0 ? Math.min(1, Math.max(0, (busy - own) / total)) : Number.NaN
}

/**
 * Checks whether an environment names a release lifecycle event.
 *
 * @param environment - The environment variables to read `npm_lifecycle_event` from.
 * @returns True if `npm_lifecycle_event` is one of `CACHE_LIFECYCLES`; false otherwise.
 * @example
 * ```ts
 * import { matchesCacheRelease } from '@orkestrel/test/server'
 *
 * matchesCacheRelease({ npm_lifecycle_event: 'prepublishOnly' }) // true
 * matchesCacheRelease({ npm_lifecycle_event: 'test' }) // false
 * ```
 */
export function matchesCacheRelease(
	environment: Readonly<Record<string, string | undefined>>,
): boolean {
	const lifecycle = environment['npm_lifecycle_event']
	return lifecycle !== undefined && CACHE_LIFECYCLES.includes(lifecycle)
}

/**
 * Resolves whether the result cache reads and writes for one call.
 *
 * @param options - The cache switch and environment.
 * @param helper - The path of the module the cache helpers load from.
 * @param host - The process environment, read for a release lifecycle event alone.
 * @returns True if the cache reads and writes; false otherwise.
 * @remarks A release lifecycle event in `options.environment` or in `host` refuses the cache, even
 * under `enabled: true`. npm resets `npm_lifecycle_event` for a nested `npm run`, so the refusal
 * detects only the top-level lifecycle event; leave `ORKESTREL_TEST_CACHE` unset for release runs.
 * Otherwise `enabled` decides, and without it the cache is on only when `ORKESTREL_TEST_CACHE` in
 * `options.environment` equals `1` and `helper` sits inside `node_modules`. Set
 * `ORKESTREL_TEST_CACHE=1` in the environment of the process that runs the tests.
 * @example
 * ```ts
 * import { resolveCacheEnabled } from '@orkestrel/test/server'
 *
 * resolveCacheEnabled({ scope: 'lint', enabled: true, environment: {} }, '/repo/src/server/helpers.ts', { npm_lifecycle_event: 'publish' }) // false
 * resolveCacheEnabled({ scope: 'lint', environment: { ORKESTREL_TEST_CACHE: '1' } }, '/repo/node_modules/@orkestrel/test/dist/src/server/index.js', {}) // true
 * ```
 */
export function resolveCacheEnabled(
	options: CacheOptions,
	helper: string,
	host: Readonly<Record<string, string | undefined>>,
): boolean {
	const environment = options.environment ?? host
	if (matchesCacheRelease(environment) || matchesCacheRelease(host)) return false
	if (options.enabled !== undefined) return options.enabled
	return environment[CACHE_ENVIRONMENT] === '1' && helper.split(sep).includes('node_modules')
}

/**
 * Resolves the entries a cache scope keeps.
 *
 * @param options - The cache limit.
 * @returns `limit`, or `CACHE_LIMIT` when it is absent.
 * @throws Thrown when `limit` is not a positive integer.
 * @example
 * ```ts
 * import { resolveCacheLimit } from '@orkestrel/test/server'
 *
 * resolveCacheLimit({ scope: 'lint', limit: 8 }) // 8
 * ```
 */
export function resolveCacheLimit(options: CacheOptions): number {
	const limit = options.limit ?? CACHE_LIMIT
	if (!isInteger(limit) || limit < 1) {
		throw new Error(`Cache limit must be a positive integer: ${String(limit)}`)
	}
	return limit
}

/**
 * Resolves the directory a cache scope's entries live in.
 *
 * @param options - The cache scope and root.
 * @returns `<root>/tmp/cache/<scope>`, absolute.
 * @throws Thrown when `scope` is not one path segment.
 * @example
 * ```ts
 * import { resolveCacheDirectory } from '@orkestrel/test/server'
 *
 * resolveCacheDirectory({ scope: 'lint', root: '/repo' }) // '/repo/tmp/cache/lint' on POSIX
 * ```
 */
export function resolveCacheDirectory(options: CacheOptions): string {
	const { scope } = options
	if (
		scope === '' ||
		scope === '.' ||
		scope === '..' ||
		scope.includes('/') ||
		scope.includes('\\')
	) {
		throw new Error(`Cache scope must be one path segment: ${JSON.stringify(scope)}`)
	}
	return join(resolve(options.root ?? process.cwd()), 'tmp', 'cache', scope)
}

/**
 * Resolves the path of the entry one cache key names.
 *
 * @param options - The cache scope and root.
 * @param key - The 64-character lowercase hexadecimal key.
 * @returns `<root>/tmp/cache/<scope>/<key>.json`, absolute.
 * @throws Thrown when `scope` is not one path segment or `key` is not 64 lowercase hexadecimal
 * characters.
 * @example
 * ```ts
 * import { resolveCachePath } from '@orkestrel/test/server'
 *
 * resolveCachePath({ scope: 'lint', root: '/repo' }, 'a'.repeat(64)) // '/repo/tmp/cache/lint/aaaa…aaaa.json' on POSIX
 * ```
 */
export function resolveCachePath(options: CacheOptions, key: string): string {
	const directory = resolveCacheDirectory(options)
	if (!/^[0-9a-f]{64}$/u.test(key)) {
		throw new Error(`Cache key must be 64 lowercase hexadecimal characters: ${JSON.stringify(key)}`)
	}
	return join(directory, `${key}.json`)
}

/**
 * Collects the module files of this package a cache key reads, from the cache helper's path.
 *
 * @param helper - The path of the module the cache helpers load from.
 * @returns The sorted file paths, or `undefined` when a source-layout `tla` directory cannot be listed.
 * @remarks In the source layout (a `.ts` helper) the files are the helper, its sibling
 * `constants.ts`, and every `.ts` file in `server/tla` and `core/tla`. In the built layout they are
 * the server bundle and the core bundle it imports.
 * @example
 * ```ts
 * import { collectCacheModules } from '@orkestrel/test/server'
 *
 * collectCacheModules('/repo/node_modules/@orkestrel/test/dist/src/server/index.js')
 * // ['/repo/node_modules/@orkestrel/test/dist/src/server/index.js', '/repo/node_modules/@orkestrel/test/dist/src/core/index.js'] on POSIX
 * ```
 */
export function collectCacheModules(helper: string): readonly string[] | undefined {
	const extension = extname(helper)
	const server = dirname(helper)
	const faces = dirname(server)
	if (extension !== '.ts') return Object.freeze([helper, join(faces, 'core', `index${extension}`)])
	const listed = attempt(() =>
		[join(server, 'tla'), join(faces, 'core', 'tla')].flatMap((directory) =>
			readdirSync(directory)
				.filter((name) => name.endsWith('.ts'))
				.map((name) => join(directory, name)),
		),
	)
	return listed.success
		? Object.freeze([helper, join(server, 'constants.ts'), ...listed.value].toSorted())
		: undefined
}

/**
 * Resolves the directory of one installed package the way Node resolves it from a base directory.
 *
 * @param base - The directory the package resolves from; a relative path resolves from
 * `process.cwd()`.
 * @param name - The package name.
 * @returns The first `node_modules/<name>` directory holding a `package.json`, or `undefined` when
 * none does.
 * @example
 * ```ts
 * import { resolveCachePackage } from '@orkestrel/test/server'
 *
 * resolveCachePackage('/repo', 'tla') // '/repo/node_modules/tla' on POSIX
 * ```
 */
export function resolveCachePackage(base: string, name: string): string | undefined {
	return (createRequire(join(resolve(base), 'package.json')).resolve.paths(name) ?? [])
		.map((path) => join(path, name))
		.find((path) => existsSync(join(path, 'package.json')))
}

/**
 * Reads the `package.json` record of one package directory.
 *
 * @param directory - The package directory.
 * @returns The parsed record, or `undefined` when the file cannot be read or is not a JSON object.
 * @example
 * ```ts
 * import { readCacheManifest } from '@orkestrel/test/server'
 *
 * readCacheManifest('/repo/node_modules/tla')?.['version'] // '0.0.22'
 * ```
 */
export function readCacheManifest(
	directory: string,
): Readonly<Record<string, unknown>> | undefined {
	const parsed = attempt((): unknown =>
		JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')),
	)
	return parsed.success && isRecord(parsed.value) ? parsed.value : undefined
}

/**
 * Lists every regular file below one directory, skipping `node_modules` directories.
 *
 * @param directory - The directory to list.
 * @returns The files sorted by `/`-joined relative path, or `undefined` when any entry is neither
 * a regular file nor a directory, a listing or stat fails, or the files and directories listed
 * exceed `CACHE_FILE_LIMIT`.
 * @remarks Listing stops at the first entry past `CACHE_FILE_LIMIT`, so an oversized tree is never
 * listed in full. A symbolic link counts as neither a file nor a directory.
 * @example
 * ```ts
 * import { listCacheFiles } from '@orkestrel/test/server'
 *
 * listCacheFiles('/repo/node_modules/tla')?.length // the file count of the installed engine
 * ```
 */
export function listCacheFiles(directory: string): readonly CacheFile[] | undefined {
	const listed = attempt((): readonly CacheFile[] | undefined => {
		const pending = ['']
		const visited: string[] = []
		const files: CacheFile[] = []
		while (pending.length > 0) {
			const folder = pending.pop() ?? ''
			const handle = opendirSync(join(directory, folder))
			try {
				for (;;) {
					const entry = handle.readSync()
					if (entry === null) break
					if (entry.isDirectory() && entry.name === 'node_modules') continue
					const path = folder === '' ? entry.name : `${folder}/${entry.name}`
					if (files.length + visited.length >= CACHE_FILE_LIMIT) return undefined
					if (entry.isDirectory()) {
						visited.push(path)
						pending.push(path)
						continue
					}
					if (!entry.isFile()) return undefined
					const status = lstatSync(join(directory, path))
					if (!status.isFile()) return undefined
					files.push(Object.freeze({ path, size: status.size, mtime: status.mtimeMs }))
				}
			} finally {
				handle.closeSync()
			}
		}
		return Object.freeze(files.toSorted((left, right) => (left.path < right.path ? -1 : 1)))
	})
	return listed.success ? listed.value : undefined
}

/**
 * Reads the `integrity` npm's hidden lockfiles list for installed packages, by real path.
 *
 * @param root - The workspace directory whose `node_modules/.package-lock.json` is read first; a
 * relative path resolves from `process.cwd()`.
 * @param paths - The real paths of the installed packages to look up.
 * @returns The listed integrity of each path found, keyed by that path; a path no readable lockfile
 * lists is absent.
 * @remarks Beside `root`'s lockfile, the lockfile of every `node_modules` directory enclosing a path
 * is read, so a workspace member whose packages sit in the workspace root's `node_modules`, or a
 * `node_modules` reached through a symbolic link, keeps its listed integrity. Each lockfile entry
 * maps through `realpathSync`, falling back to its joined path when it does not resolve; the first
 * lockfile that lists a path wins.
 * @example
 * ```ts
 * import { readCacheIntegrity } from '@orkestrel/test/server'
 *
 * readCacheIntegrity('/repo', ['/repo/node_modules/tla'])['/repo/node_modules/tla'] // 'sha512-…'
 * ```
 */
export function readCacheIntegrity(
	root: string,
	paths: readonly string[],
): Readonly<Record<string, string>> {
	const folders = new Set([
		join(resolve(root), 'node_modules'),
		...paths.flatMap((path) => {
			const parts = path.split(sep)
			return parts.flatMap((part, index) =>
				part === 'node_modules' ? [parts.slice(0, index + 1).join(sep)] : [],
			)
		}),
	])
	const listed = new Map<string, string>()
	for (const folder of folders) {
		const parsed = attempt((): unknown =>
			JSON.parse(readFileSync(join(folder, '.package-lock.json'), 'utf8')),
		)
		const lock = parsed.success ? parsed.value : undefined
		const packages = isRecord(lock) ? lock['packages'] : undefined
		for (const [key, entry] of Object.entries(isRecord(packages) ? packages : {})) {
			const integrity = isRecord(entry) ? entry['integrity'] : undefined
			if (!isString(integrity)) continue
			const joined = key.startsWith('node_modules/')
				? join(folder, key.slice('node_modules/'.length))
				: join(dirname(folder), key)
			const real = attempt(() => realpathSync(joined))
			const path = real.success ? real.value : joined
			if (!listed.has(path)) listed.set(path, integrity)
		}
	}
	return Object.freeze(
		Object.fromEntries(
			paths.flatMap((path) => {
				const integrity = listed.get(path)
				return integrity === undefined ? [] : [[path, integrity]]
			}),
		),
	)
}

/**
 * Reads every installed package one package directory's `dependencies` reach, transitively.
 *
 * @param directory - The real path of the package whose `dependencies` the walk starts from.
 * @param root - The workspace directory whose hidden lockfile `readCacheIntegrity` reads first.
 * @returns The reached packages sorted by name and version, or `undefined` when a manifest, a
 * dependency, or a version cannot be read, or the walk reaches more than `CACHE_PACKAGE_LIMIT`
 * packages.
 * @remarks Each dependency resolves from the real path of the package that declares it, so a
 * linked or nested install keys the copy Node loads. A package reached twice joins once, so a
 * dependency cycle ends.
 * @example
 * ```ts
 * import { readCacheDependencies } from '@orkestrel/test/server'
 *
 * readCacheDependencies('/repo/node_modules/tla', '/repo')
 * // [{ name: '@typescript/old', version: '6.0.3', integrity: 'sha512-…' }, { name: '@typescript/typescript6', … }]
 * ```
 */
export function readCacheDependencies(
	directory: string,
	root: string,
): readonly CachePackage[] | undefined {
	const manifest = readCacheManifest(directory)
	if (manifest === undefined) return undefined
	const declared = manifest['dependencies']
	const pending = Object.keys(isRecord(declared) ? declared : {}).map((name) => ({
		base: directory,
		name,
	}))
	const visited = new Set<string>()
	const found: Array<{ name: string; version: string; path: string }> = []
	while (pending.length > 0) {
		const next = pending.pop()
		if (next === undefined) break
		const location = resolveCachePackage(next.base, next.name)
		if (location === undefined) return undefined
		const real = attempt(() => realpathSync(location))
		if (!real.success) return undefined
		if (visited.has(real.value)) continue
		visited.add(real.value)
		if (visited.size > CACHE_PACKAGE_LIMIT) return undefined
		const read = readCacheManifest(real.value)
		const version = read?.['version']
		if (read === undefined || !isString(version)) return undefined
		found.push({ name: next.name, version, path: real.value })
		const nested = read['dependencies']
		for (const name of Object.keys(isRecord(nested) ? nested : {})) {
			pending.push({ base: real.value, name })
		}
	}
	const integrity = readCacheIntegrity(
		root,
		found.map((entry) => entry.path),
	)
	const packages = found.map((entry): CachePackage => {
		const listed = integrity[entry.path]
		return Object.freeze({
			name: entry.name,
			version: entry.version,
			...(listed === undefined ? {} : { integrity: listed }),
		})
	})
	return Object.freeze(
		packages.toSorted((left, right) =>
			left.name === right.name
				? left.version.localeCompare(right.version, 'en')
				: left.name.localeCompare(right.name, 'en'),
		),
	)
}

/**
 * Reads the identity of one installed tool package, resolved from a workspace root.
 *
 * @param root - The workspace directory the package resolves from; a relative path resolves from
 * `process.cwd()`.
 * @param name - The package name.
 * @returns The package version, lockfile integrity, transitive dependencies, and files, or
 * `undefined` when the package, its version, a reached dependency, or its file listing cannot be
 * read.
 * @remarks The package directory resolves to its real path before `listCacheFiles` lists it and
 * `readCacheDependencies` walks it. Files join by path, size, and modification time, never by
 * content.
 * @example
 * ```ts
 * import { readCacheTool } from '@orkestrel/test/server'
 *
 * readCacheTool(process.cwd(), 'tla')?.version // '0.0.22'
 * ```
 */
export function readCacheTool(root: string, name: string): CacheTool | undefined {
	const location = resolveCachePackage(root, name)
	if (location === undefined) return undefined
	const real = attempt(() => realpathSync(location))
	if (!real.success) return undefined
	const directory = real.value
	const manifest = readCacheManifest(directory)
	if (manifest === undefined) return undefined
	const version = manifest['version']
	if (!isString(version)) return undefined
	const dependencies = readCacheDependencies(directory, root)
	if (dependencies === undefined) return undefined
	const files = listCacheFiles(directory)
	if (files === undefined) return undefined
	const listed = readCacheIntegrity(root, [directory])[directory]
	return Object.freeze({
		name,
		version,
		...(listed === undefined ? {} : { integrity: listed }),
		dependencies,
		files,
	})
}

/**
 * Reads every input one cache key digests.
 *
 * @param options - The cache scope, tools, variables, and root.
 * @param parts - The caller's inputs the entry depends on, in order.
 * @param helper - The path of the module the cache helpers load from.
 * @param host - The process environment the named variables are read from.
 * @returns The identity, or `undefined` when a module file, this package's `package.json` or
 * built-layout version, a dependency it reaches, or a tool cannot be read.
 * @throws Thrown when the host refuses an operation outside the guarded reads.
 * @remarks This package's root is the directory holding `src/server` in the source layout and
 * `dist/src/server` in the built layout; its real path's `package.json` supplies `version` in the
 * built layout and the `dependencies` `readCacheDependencies` walks in both. `readCacheIntegrity`
 * supplies every integrity from `root`'s hidden lockfile and the lockfile enclosing each package.
 * @example
 * ```ts
 * import { readCacheIdentity } from '@orkestrel/test/server'
 *
 * readCacheIdentity({ scope: 'lint' }, ['const value = 1\n'], '/repo/src/server/helpers.ts', process.env)?.node // process.version
 * ```
 */
export function readCacheIdentity(
	options: CacheOptions,
	parts: readonly string[],
	helper: string,
	host: Readonly<Record<string, string | undefined>>,
): CacheIdentity | undefined {
	const paths = collectCacheModules(helper)
	if (paths === undefined) return undefined
	const modules = attempt(() =>
		paths.map((path): CacheModule => {
			const real = realpathSync(path)
			return Object.freeze({
				path: real,
				digest: createHash('sha256').update(readFileSync(real)).digest('hex'),
			})
		}),
	)
	if (!modules.success) return undefined
	const built = extname(helper) !== '.ts'
	const faces = dirname(dirname(helper))
	const located = attempt(() => realpathSync(built ? dirname(dirname(faces)) : dirname(faces)))
	if (!located.success) return undefined
	const manifest = readCacheManifest(located.value)
	if (manifest === undefined) return undefined
	const own = built ? manifest['version'] : undefined
	if (built && !isString(own)) return undefined
	const root = resolve(options.root ?? process.cwd())
	const dependencies = readCacheDependencies(located.value, root)
	if (dependencies === undefined) return undefined
	const names = [...new Set(options.tools ?? [])]
	const tools = names.flatMap((name) => {
		const tool = readCacheTool(root, name)
		return tool === undefined ? [] : [tool]
	})
	if (tools.length !== names.length) return undefined
	const variables = Object.fromEntries(
		[...new Set(options.variables ?? [])].toSorted().map((name) => [name, host[name]]),
	)
	return Object.freeze({
		scope: options.scope,
		node: process.version,
		...(isString(own) ? { version: own } : {}),
		platform: process.platform,
		arch: process.arch,
		dependencies,
		tools: Object.freeze(tools),
		modules: Object.freeze(
			modules.value.toSorted((left, right) => left.path.localeCompare(right.path, 'en')),
		),
		variables: Object.freeze(variables),
		parts: Object.freeze([...parts]),
	})
}

/**
 * Computes the lowercase hexadecimal SHA-256 digest of one cache identity.
 *
 * @param identity - Every input the key digests.
 * @returns The 64-character key.
 * @remarks An unset variable and an empty one digest differently, and so do an unlisted integrity
 * and a listed one.
 * @example
 * ```ts
 * import { computeCacheDigest } from '@orkestrel/test/server'
 *
 * computeCacheDigest({ scope: 'lint', node: 'v22.18.0', platform: 'linux', arch: 'x64', dependencies: [], tools: [], modules: [], variables: {}, parts: [] }) // a 64-character hex key
 * ```
 */
export function computeCacheDigest(identity: CacheIdentity): string {
	const text = JSON.stringify([
		identity.scope,
		identity.node,
		identity.version,
		identity.platform,
		identity.arch,
		identity.dependencies.map((entry) => [entry.name, entry.version, entry.integrity]),
		identity.tools.map((tool) => [
			tool.name,
			tool.version,
			tool.integrity,
			tool.dependencies.map((entry) => [entry.name, entry.version, entry.integrity]),
			tool.files.map((file) => [file.path, file.size, file.mtime]),
		]),
		identity.modules.map((entry) => [entry.path, entry.digest]),
		Object.keys(identity.variables)
			.toSorted()
			.map((name) => [name, identity.variables[name]]),
		identity.parts,
	])
	return createHash('sha256').update(text).digest('hex')
}

/**
 * Computes the key one cache entry is stored under, or returns nothing when the cache is off for this call.
 *
 * @param options - The cache scope, tools, variables, root, switch, and environment.
 * @param parts - The caller's inputs the entry depends on, in order.
 * @returns The lowercase hexadecimal SHA-256 key, or `undefined` when `resolveCacheEnabled` refuses
 * the cache or `readCacheIdentity` cannot read or throws while reading the identity.
 * @throws Thrown when `scope` is not one path segment.
 * @remarks The key digests `readCacheIdentity` for this module's own path, and `process.env`
 * supplies the release lifecycle check and the named variables. Compute the key once per call and
 * pass it to `readCache` and `writeCache`.
 * @example
 * ```ts
 * import { computeCacheKey } from '@orkestrel/test/server'
 *
 * computeCacheKey({ scope: 'lint', enabled: true, environment: {} }, ['const value = 1\n']) // a 64-character hex key
 * computeCacheKey({ scope: 'lint', environment: {} }, ['const value = 1\n']) // undefined
 * ```
 */
export function computeCacheKey(
	options: CacheOptions,
	parts: readonly string[],
): string | undefined {
	resolveCacheDirectory(options)
	const helper = fileURLToPath(import.meta.url)
	if (!resolveCacheEnabled(options, helper, process.env)) return undefined
	const identity = attempt(() => readCacheIdentity(options, parts, helper, process.env))
	return identity.success && identity.value !== undefined
		? computeCacheDigest(identity.value)
		: undefined
}

/**
 * Reads the text stored under one cache key, or returns nothing on a miss.
 *
 * @param options - The cache scope and root.
 * @param key - The key `computeCacheKey` returned.
 * @returns The stored text, or `undefined` when the entry is not a regular file of at most
 * `CACHE_ENTRY_LIMIT` bytes or cannot be read.
 * @throws Thrown when `scope` is not one path segment or `key` is not 64 lowercase hexadecimal
 * characters.
 * @remarks The entry opens with `O_NOFOLLOW` and `O_NONBLOCK` where the platform defines them, and
 * the open descriptor's `fstat` gates the read, so a directory, a FIFO, or an oversized file named
 * `<key>.json` is a miss and never blocks. A symbolic link named `<key>.json` is a miss on a
 * platform that defines `O_NOFOLLOW`; a platform without it, such as Windows, follows the link and
 * reads a regular file behind it. The caller validates the text and treats a malformed entry as a
 * miss.
 * @example
 * ```ts
 * import { computeCacheKey, readCache } from '@orkestrel/test/server'
 *
 * const options = { scope: 'lint', enabled: true, environment: {} }
 * const key = computeCacheKey(options, ['const value = 1\n'])
 * if (key !== undefined) readCache(options, key) // the stored text, or undefined on a miss
 * ```
 */
export function readCache(options: CacheOptions, key: string): string | undefined {
	const path = resolveCachePath(options, key)
	const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
	const opened = attempt(() => openSync(path, flags))
	if (!opened.success) return undefined
	try {
		const status = attempt(() => fstatSync(opened.value))
		if (!status.success || !status.value.isFile() || status.value.size > CACHE_ENTRY_LIMIT) {
			return undefined
		}
		const buffer = Buffer.alloc(status.value.size)
		const count = attempt(() => readSync(opened.value, buffer, 0, buffer.length, 0))
		return count.success ? buffer.toString('utf8', 0, count.value) : undefined
	} finally {
		attempt(() => closeSync(opened.value))
	}
}

/**
 * Writes the text for one cache key, then removes the oldest entries past the scope's limit.
 *
 * @param options - The cache scope, root, and limit.
 * @param key - The key `computeCacheKey` returned.
 * @param text - The text to store.
 * @throws Thrown when `scope` is not one path segment, `key` is not 64 lowercase hexadecimal
 * characters, `limit` is not a positive integer, or the host refuses the write.
 * @remarks The entry is written to a temporary `<key>.json.<pid>.<uuid>.tmp` file, then renamed into
 * place, so a reader never sees a partial entry and concurrent writers of one key leave one whole
 * file. The write has no `fsync` before the rename, so after a crash an entry can be empty or
 * partial, and the caller's validation turns it into a miss. A failed write or rename removes its
 * temporary file before rethrowing. Afterwards the write
 * removes such temporary files older than `CACHE_STALE_MS` and the oldest
 * `<key>.json` entries past the limit, touching only regular files of those two name forms and
 * skipping any it cannot read or remove.
 * @example
 * ```ts
 * import { mkdtempSync } from 'node:fs'
 * import { tmpdir } from 'node:os'
 * import { join } from 'node:path'
 * import { readCache, writeCache } from '@orkestrel/test/server'
 *
 * const options = { scope: 'lint', root: mkdtempSync(join(tmpdir(), 'cache-')) }
 * const key = 'a'.repeat(64)
 * writeCache(options, key, '{"findings":[]}')
 * readCache(options, key) // '{"findings":[]}'
 * ```
 */
export function writeCache(options: CacheOptions, key: string, text: string): void {
	const limit = resolveCacheLimit(options)
	const target = resolveCachePath(options, key)
	const directory = dirname(target)
	const name = `${key}.json`
	mkdirSync(directory, { recursive: true })
	const temporary = join(directory, `${name}.${process.pid}.${randomUUID()}.tmp`)
	try {
		writeFileSync(temporary, text)
		renameSync(temporary, target)
	} catch (error) {
		attempt(() => rmSync(temporary, { force: true }))
		throw error
	}
	const listing = attempt(() => readdirSync(directory, { withFileTypes: true }))
	if (!listing.success) return
	const now = Date.now()
	const ages = listing.value
		.filter(
			(entry) =>
				entry.isFile() &&
				entry.name !== name &&
				(/^[0-9a-f]{64}\.json$/u.test(entry.name) ||
					/^[0-9a-f]{64}\.json\.\d+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/u.test(
						entry.name,
					)),
		)
		.flatMap((entry) => {
			const status = attempt(() => statSync(join(directory, entry.name)))
			return status.success ? [{ name: entry.name, time: status.value.mtimeMs }] : []
		})
	const stale = ages.filter(
		(entry) => entry.name.endsWith('.tmp') && now - entry.time > CACHE_STALE_MS,
	)
	const entries = ages.filter((entry) => entry.name.endsWith('.json'))
	const excess = entries
		.toSorted((left, right) => left.time - right.time)
		.slice(0, Math.max(0, entries.length + 1 - limit))
	for (const entry of [...stale, ...excess]) {
		attempt(() => rmSync(join(directory, entry.name), { force: true }))
	}
}
