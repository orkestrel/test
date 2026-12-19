import {
	buildProgressText,
	cleanupHeldProcess,
	countSocketHandles,
	createProgressStream,
	overrideTemporaryDirectory,
	probePermissionHold,
	PROGRESS_BAIL_EVENTS,
	PROGRESS_BROKEN_EVENTS,
	PROGRESS_LIVE_EVENTS,
	PROGRESS_WALL,
	TestChildHandle,
} from '../../setupServer.js'
import type { Duplex } from 'node:stream'
import type {
	HostLoad,
	ProgressCancelEvent,
	ProgressCaseEvent,
	ProgressConsoleFilter,
	ProgressDrift,
	ProgressEndEvent,
	ProgressInitEvent,
	ProgressRun,
	ProgressSpan,
	ProgressSpanEvent,
} from '@src/server'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { createServer as createHTTPServer } from 'node:http'
import { connect, createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import {
	captureError,
	captureProduction,
	createRecorder,
	requireValue,
	retryUntil,
	TIMER_LEAD,
	waitForCondition,
	waitForDelay,
} from '@src/core'
import {
	alignLoopClock,
	chooseFiles,
	compareProgressSpans,
	computeHostBusy,
	computeProgress,
	computeProgressDrift,
	computeProgressRun,
	computeProgressSpans,
	createLink,
	createLoopback,
	createScratch,
	destroyScratch,
	executeNodeProbe,
	executeNodeScript,
	extractProgressError,
	extractProgressEvents,
	filterProgressConsole,
	filterProgressEvents,
	filterProgressScopes,
	hasScratchPath,
	installProgressConsole,
	isExcluded,
	isRunning,
	matchesIdentity,
	matchesPlannedCase,
	matchesProgressReporter,
	normalizeProgressPath,
	PROGRESS_BRAND,
	ProgressReporter,
	readCapture,
	readCollector,
	readErrorCode,
	readFileSnapshot,
	readHostLoad,
	readIdentity,
	readInventory,
	readLoopClock,
	readProgress,
	redactProgressText,
	removeTree,
	renderDuration,
	PROGRESS_SPAN_LIMIT,
	renderProgress,
	renderProgressDrift,
	renderProgressFailure,
	renderProgressIdentity,
	renderProgressPulse,
	renderProgressSpans,
	renderProgressSummary,
	requestUpgrade,
	requireContained,
	resolveContained,
	resolveProgressLimit,
	wrapProgressConsole,
	resolveProgressMode,
	resolveProgressPaths,
	settleHeap,
	supportsCase,
	supportsMode,
	terminateChild,
	terminatePid,
	waitForSocketClose,
} from '@src/server'
import { describe, expect, it } from 'vitest'
import {
	createChooserFixture,
	DIRECTORY_LINKS,
	FILE_LINKS,
	FOREIGN_ROOT_PATHS,
	HOST_PROBES,
	matchesExitWindow,
	readChooserListeners,
	scanThreadStates,
	THREAD_EXIT_SOURCE,
	ZOMBIE_SOURCE,
} from '../../setupServer.js'

describe('loop clock', () => {
	it('reads whole loop milliseconds and advances across an aligned offset', () => {
		const before = readLoopClock()
		const started = performance.now()
		alignLoopClock(5)
		expect(Number.isInteger(before)).toBe(true)
		expect(readLoopClock()).toBeGreaterThan(before)
		expect(performance.now() - started).toBeGreaterThanOrEqual(5)
	})

	it('bounds late-armed real timers and controls the unadjusted lower bound', async (context) => {
		const spans: number[] = []
		for (const _ of Array.from({ length: 50 })) {
			alignLoopClock(0.9)
			const started = performance.now()
			const delayed = waitForDelay(10)
			alignLoopClock()
			await delayed
			spans.push(performance.now() - started)
		}
		expect(spans).toHaveLength(50)
		for (const span of spans) expect(span).toBeGreaterThanOrEqual(10 - TIMER_LEAD)
		const minimum = Math.min(...spans)
		context.skip(minimum >= 10, `No short timer in ${spans.length} samples; minimum ${minimum} ms`)
		expect(minimum).toBeLessThan(10)
		expect(() => {
			for (const span of spans) expect(span).toBeGreaterThanOrEqual(10)
		}).toThrow(/greater than or equal to 10/)
	})
})

describe('readCollector', () => {
	it('returns a function that frees an object nothing references', async () => {
		const collect = readCollector()
		const ref = new WeakRef({ payload: Array.from({ length: 1_000 }, () => 0) })
		await waitForDelay(0)
		collect()

		expect(ref.deref()).toBeUndefined()
	})

	it('returns a collector on repeated reads', () => {
		expect(typeof readCollector()).toBe('function')
		expect(typeof readCollector()).toBe('function')
	})
})

describe('settleHeap', () => {
	it('runs three collections separated by real timer turns', async () => {
		const stamps = createRecorder<readonly [number]>()
		await settleHeap(() => stamps.handler(performance.now()))
		const [first, second, third] = stamps.calls.map(([stamp]) => stamp)

		expect(stamps.count).toBe(3)
		expect(requireValue(second) - requireValue(first)).toBeGreaterThanOrEqual(10 - TIMER_LEAD)
		expect(requireValue(third) - requireValue(second)).toBeGreaterThanOrEqual(10 - TIMER_LEAD)
	})

	it('frees a weakly held object the current job still keeps alive', async () => {
		const collect = readCollector()
		const ref = new WeakRef({ payload: Array.from({ length: 1_000 }, () => 0) })
		await settleHeap(collect)

		expect(ref.deref()).toBeUndefined()
	})
})

describe('readCapture', () => {
	it('hashes disk bytes and detects a same-length replacement', async () => {
		const scratch = createScratch({ files: { 'captured frame.png': 'abc' } })
		const path = join(scratch.path, 'captured frame.png')
		try {
			expect(await readCapture(path)).toBe(
				'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
			)
			scratch.write('captured frame.png', 'abd')
			expect(await readCapture(path)).not.toBe(
				'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
			)
			scratch.write('captured frame.png', '')
			expect(await readCapture(path)).toBe(
				'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
			)
			scratch.remove('captured frame.png')
			await expect(readCapture(path)).rejects.toThrow('ENOENT')
			await expect(readCapture('relative.png')).rejects.toThrow(
				'Capture path must be absolute: relative.png',
			)
		} finally {
			scratch.destroy()
		}
	})
})

// The child announces itself on stdout and then parks on a timer that never fires within a test, so
// it holds its working directory until the parent kills it. A child that self-exits on a fixed delay
// raced the assertions that read the hold — whether it was still alive when the un-retried baseline
// ran was a coin toss — so every following hold is bounded by the parent rather than by a clock.
const HOLD_CWD = "process.stdout.write('ready\\n'); setTimeout(() => {}, 1e9)"

// Removing a directory entry needs write permission on its parent, and two different hosts decline
// to enforce that: Windows ignores the bit, and a POSIX uid of 0 is exempt from the check the bit
// describes. `supportsMode` cannot answer this, because it reads whether a bit is stored rather than
// whether it is enforced, and a root POSIX host stores it faithfully and enforces nothing. So the
// mechanism itself is attempted here — strip the parent, try the removal, read the host's answer —
// and the following case is keyed to that refusal rather than to a platform or a user name.
const PERMISSION_HOLD_REFUSES_REMOVAL = probePermissionHold()

// `resolveContained` refuses a target whose root-relative spelling is itself absolute, and `relative`
// answers that way only where the two paths carry roots that differ. The mechanism is asked of this
// host rather than read off its name: a host placing every absolute path under one root always
// answers relatively, so the selection is empty there and the case keyed to it does not apply.
const HOST_ROOT = resolve(tmpdir())
const FOREIGN_ROOTS = FOREIGN_ROOT_PATHS.filter((target) =>
	isAbsolute(relative(HOST_ROOT, resolve(HOST_ROOT, target))),
)

// `readInventory` builds a key from `relative`'s spelling, which separates segments with the host's
// own separator, and converts that separator to `/`. Where the host already spells a nested path with
// `/` the conversion is a no-op and proves nothing, so the gate is that reading rather than a
// platform name.
const NESTED_PATH = relative('root', join('root', 'nested', 'file.txt'))
const NATIVE_SEPARATOR_DIFFERS = NESTED_PATH.includes(sep) && !NESTED_PATH.includes('/')

describe('resolveContained', () => {
	it('resolves relative and absolute contained targets and rejects escapes', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-contained-'))
		try {
			expect(resolveContained(root, 'nested/file.txt')).toBe(join(root, 'nested', 'file.txt'))
			expect(resolveContained(root, join(root, 'nested'))).toBe(join(root, 'nested'))
			expect(resolveContained(root, '../outside')).toBeUndefined()
			expect(resolveContained(root, join(root, '..', 'outside'))).toBeUndefined()
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	it.runIf(FOREIGN_ROOTS.length > 0)('refuses a target carrying a root of its own', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-contained-foreign-'))
		try {
			for (const target of FOREIGN_ROOTS) {
				// The path-containment branch keyed to `..` is provably not the one answering: the spelling
				// `relative` returns for this pair is absolute and names no ancestor segment.
				const path = relative(root, resolve(root, target))
				expect(isAbsolute(path)).toBe(true)
				expect(path.startsWith('..')).toBe(false)
				expect(resolveContained(root, target)).toBeUndefined()
			}

			// The same root still resolves a contained target, so the preceding refusals are the foreign
			// root's doing rather than a helper refusing everything it is handed.
			expect(resolveContained(root, 'nested/file.txt')).toBe(join(root, 'nested', 'file.txt'))
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})
})

describe('requireContained', () => {
	it('returns the absolute contained target for a relative and an absolute spelling', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-required-'))
		try {
			expect(requireContained(root, 'nested/file.txt')).toBe(join(root, 'nested', 'file.txt'))
			expect(requireContained(root, join(root, 'nested'))).toBe(join(root, 'nested'))
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	it('refuses an escape with the message naming the target it was given', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-required-escape-'))
		try {
			expect(() => requireContained(root, '../escape.ts')).toThrow(
				new Error('Path outside scratch directory: ../escape.ts'),
			)
			expect(() => requireContained(root, join(root, '..', 'escape.ts'))).toThrow(
				`Path outside scratch directory: ${join(root, '..', 'escape.ts')}`,
			)
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})
})

describe('hasScratchPath', () => {
	it('reads contained relative and absolute entries and missing paths', () => {
		const scratch = createScratch({ files: { 'nested/entry.txt': 'present' } })
		try {
			expect(hasScratchPath(scratch.path, 'nested/entry.txt')).toBe(true)
			expect(hasScratchPath(scratch.path, join(scratch.path, 'nested/entry.txt'))).toBe(true)
			expect(hasScratchPath(scratch.path, '')).toBe(true)
			expect(hasScratchPath(scratch.path, '.')).toBe(true)
			expect(hasScratchPath(scratch.path, 'missing')).toBe(false)
		} finally {
			scratch.destroy()
		}
		expect(hasScratchPath(scratch.path, '.')).toBe(false)
		expect(hasScratchPath(scratch.path, 'nested/entry.txt')).toBe(false)
	})

	it('refuses escapes before inspecting a missing root', () => {
		const scratch = createScratch()
		scratch.destroy()
		expect(() => hasScratchPath(scratch.path, '../escape')).toThrow(
			'Path outside scratch directory: ../escape',
		)
		const outside = dirname(scratch.path)
		expect(() => hasScratchPath(scratch.path, outside)).toThrow(
			`Path outside scratch directory: ${outside}`,
		)
	})

	it('refuses a file root', () => {
		const scratch = createScratch({ files: { 'entry.txt': 'present' } })
		try {
			expect(() => hasScratchPath(join(scratch.path, 'entry.txt'), '.')).toThrow(
				'Scratch path is not a directory',
			)
		} finally {
			scratch.destroy()
		}
	})

	it.runIf(DIRECTORY_LINKS)('follows intermediate links and refuses a symbolic-link root', () => {
		const scratch = createScratch({ files: { 'nested/entry.txt': 'present' } })
		try {
			const gate = scratch.link('gate', join(scratch.path, 'nested'))
			expect(hasScratchPath(scratch.path, 'gate/entry.txt')).toBe(true)
			expect(() => hasScratchPath(gate, '.')).toThrow('Scratch directory is a symbolic link')
		} finally {
			scratch.destroy()
		}
	})

	it.runIf(FILE_LINKS)('counts a dangling final link as present', () => {
		const scratch = createScratch()
		try {
			scratch.link('dangling', 'missing')
			expect(hasScratchPath(scratch.path, 'dangling')).toBe(true)
			expect(existsSync(join(scratch.path, 'dangling'))).toBe(false)
		} finally {
			scratch.destroy()
		}
	})
})

describe('readIdentity', () => {
	it('reads the three fields off a real allocation, and matches that allocation', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-identity-'))
		try {
			const status = statSync(root, { bigint: true })
			const identity = readIdentity(status)

			expect(identity).toStrictEqual({
				birth: status.birthtimeNs,
				device: status.dev,
				inode: status.ino,
			})
			expect(typeof identity.inode).toBe('bigint')
			expect(typeof identity.birth).toBe('bigint')
			expect(matchesIdentity(identity, readIdentity(lstatSync(root, { bigint: true })))).toBe(true)
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	it('reads a different allocation as a different identity', () => {
		const first = mkdtempSync(join(tmpdir(), 'orkestrel-test-identity-first-'))
		const second = mkdtempSync(join(tmpdir(), 'orkestrel-test-identity-second-'))
		try {
			expect(
				matchesIdentity(
					readIdentity(statSync(first, { bigint: true })),
					readIdentity(statSync(second, { bigint: true })),
				),
			).toBe(false)
		} finally {
			rmSync(first, { force: true, recursive: true })
			rmSync(second, { force: true, recursive: true })
		}
	})
})

describe('readErrorCode', () => {
	it('reads the code off a real host refusal', () => {
		const missing = join(mkdtempSync(join(tmpdir(), 'orkestrel-test-code-')), 'absent.txt')

		expect(readErrorCode(captureError(() => readFileSync(missing, 'utf8')))).toBe('ENOENT')
	})

	it('reads a plain object, and answers undefined for a non-string code', () => {
		expect(readErrorCode({ code: 'EPERM' })).toBe('EPERM')
		expect(readErrorCode(Object.assign(new Error('refused'), { code: 'EPERM' }))).toBe('EPERM')
		expect(readErrorCode(Object.assign(new Error('refused'), { code: 13 }))).toBeUndefined()
		expect(readErrorCode(new Error('refused'))).toBeUndefined()
	})

	it('reads a null-prototype record and answers undefined for every value carrying no code', () => {
		const record: Record<string, unknown> = Object.create(null)
		record.code = 'EBUSY'

		expect(readErrorCode(record)).toBe('EBUSY')
		expect(readErrorCode(Object.create(null))).toBeUndefined()
		expect(readErrorCode(null)).toBeUndefined()
		expect(readErrorCode(undefined)).toBeUndefined()
		expect(readErrorCode('EPERM')).toBeUndefined()
	})
})

describe('matchesIdentity', () => {
	// Plain triples rather than a real allocation: every replacement state a filesystem test can
	// reach on one host keeps the same device, so only a pure call can drive that field.
	it('accepts a triple matching in every field', () => {
		expect(
			matchesIdentity({ birth: 3n, device: 1n, inode: 2n }, { birth: 3n, device: 1n, inode: 2n }),
		).toBe(true)
	})

	it('refuses a triple whose device differs', () => {
		expect(
			matchesIdentity({ birth: 3n, device: 9n, inode: 2n }, { birth: 3n, device: 1n, inode: 2n }),
		).toBe(false)
	})

	it('refuses a triple whose index node differs', () => {
		expect(
			matchesIdentity({ birth: 3n, device: 1n, inode: 9n }, { birth: 3n, device: 1n, inode: 2n }),
		).toBe(false)
	})

	it('refuses a triple whose index nodes differ only past 2^53', () => {
		expect(
			matchesIdentity(
				{ birth: 3n, device: 1n, inode: 21110623254352703n },
				{ birth: 3n, device: 1n, inode: 21110623254352704n },
			),
		).toBe(false)
	})

	it('refuses a triple whose creation time differs', () => {
		expect(
			matchesIdentity({ birth: 9n, device: 1n, inode: 2n }, { birth: 3n, device: 1n, inode: 2n }),
		).toBe(false)
	})
})

describe('removeTree', () => {
	// A live process's current working directory blocks its ancestors' removal on Windows only;
	// POSIX permits removing a directory that is a process's cwd, so the two hosts need separate
	// cases rather than a runtime branch around one shared `expect`.
	it.runIf(process.platform === 'win32')(
		'retries past a live process holding the tree as its working directory, where the un-retried baseline fails',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-remove-tree-'))
			const held = join(root, 'held')
			mkdirSync(held)
			const child = spawn(process.execPath, ['-e', HOLD_CWD], {
				cwd: held,
				stdio: ['ignore', 'pipe', 'ignore'],
			})
			try {
				// The child is provably alive and holding the directory after it has spoken, so the
				// un-retried baseline throws deterministically rather than by luck of timing.
				await once(child.stdout, 'data')

				expect(() => rmSync(root, { force: true, recursive: true })).toThrow(
					/EPERM|EBUSY|ENOTEMPTY/,
				)

				// Kill releases the handle, but Windows frees it a beat later — exactly the lag
				// `removeTree`'s bounded retry is built to outlast.
				child.kill()
				removeTree(root)
				expect(existsSync(root)).toBe(false)
			} finally {
				await cleanupHeldProcess(child, root)
			}
		},
	)

	it.runIf(process.platform !== 'win32')(
		'removes the tree while a live process holds it as its working directory',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-remove-tree-'))
			const held = join(root, 'held')
			mkdirSync(held)
			const child = spawn(process.execPath, ['-e', HOLD_CWD], {
				cwd: held,
				stdio: ['ignore', 'pipe', 'ignore'],
			})
			try {
				await once(child.stdout, 'data')

				removeTree(root)
				expect(existsSync(root)).toBe(false)
			} finally {
				await cleanupHeldProcess(child, root)
			}
		},
	)
})

describe('isExcluded', () => {
	it('matches the key itself, an ancestor, and the root, and rejects a sibling', () => {
		expect(isExcluded('src/index.ts', ['src/index.ts'])).toBe(true)
		expect(isExcluded('src/index.ts', ['src'])).toBe(true)
		expect(isExcluded('src/index.ts', [''])).toBe(true)
		expect(isExcluded('src-other/index.ts', ['src'])).toBe(false)
		expect(isExcluded('src/index.ts', [])).toBe(false)
	})
})

describe('createLink', () => {
	// `createLink` links a directory, so a host whose volume creates neither a symbolic link nor the
	// junction it falls back to has no link for this case to follow. `supportsDirectoryLinks` reads
	// that capability, which is what `DIRECTORY_LINKS` carries.
	it.runIf(DIRECTORY_LINKS)('links a directory named by an absolute source', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-link-absolute-'))
		const source = join(root, 'source')
		const path = join(root, 'linked')
		try {
			mkdirSync(source)
			writeFileSync(join(source, 'file.txt'), 'linked')

			createLink(path, source)

			expect(lstatSync(path).isSymbolicLink()).toBe(true)
			expect(readFileSync(join(path, 'file.txt'), 'utf8')).toBe('linked')
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	// The link this case resolves is a directory link too, so it takes the same capability gate as
	// the preceding case.
	it.runIf(DIRECTORY_LINKS)("resolves a relative source against the link's own directory", () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-link-relative-'))
		const nested = join(root, 'nested')
		try {
			mkdirSync(join(nested, 'source'), { recursive: true })
			writeFileSync(join(nested, 'source', 'file.txt'), 'nested')

			// The decoy carries the same name one level up, so a source resolved against the working
			// directory or against the root reaches it and reads back the other text.
			mkdirSync(join(root, 'source'))
			writeFileSync(join(root, 'source', 'file.txt'), 'decoy')

			createLink(join(nested, 'linked'), 'source')

			expect(readFileSync(join(nested, 'linked', 'file.txt'), 'utf8')).toBe('nested')
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	it.runIf(DIRECTORY_LINKS)('creates a dangling link for a source that does not exist', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-link-dangling-'))
		const path = join(root, 'dangling')
		try {
			createLink(path, join(root, 'missing'))

			expect(lstatSync(path).isSymbolicLink()).toBe(true)
			expect(existsSync(path)).toBe(false)
			expect(() => readFileSync(path, 'utf8')).toThrow('ENOENT')
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	it.runIf(DIRECTORY_LINKS)('surfaces the host EEXIST when the link path is occupied', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-link-occupied-'))
		const source = join(root, 'source')
		const occupied = join(root, 'occupied')
		try {
			mkdirSync(source)
			mkdirSync(occupied)
			writeFileSync(join(occupied, 'kept.txt'), 'kept')

			expect(() => createLink(occupied, source)).toThrow('EEXIST')

			expect(lstatSync(occupied).isSymbolicLink()).toBe(false)
			expect(readFileSync(join(occupied, 'kept.txt'), 'utf8')).toBe('kept')
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	it.runIf(!FILE_LINKS && DIRECTORY_LINKS)(
		'refuses a source that exists as a file and leaves the link path empty',
		() => {
			// A directory link accepts a file source and produces a link no reader can follow, so the
			// fallback refuses it and rethrows the refusal the symbolic-link attempt reported.
			const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-link-file-source-'))
			const source = join(root, 'source.txt')
			const path = join(root, 'linked.txt')
			try {
				writeFileSync(source, 'source')

				// The host-populated fields are what pin the rethrow. Object identity is unreachable
				// without an injection seam admitting a known refusal, and this fallback rethrows an
				// error the host constructed, so `syscall` and `errno` are the discriminator: a fresh
				// error written here carries neither, and `code` alone is a field anyone can copy.
				// `syscall` names the call the fallback rethrows from and `errno` is host-varying, so
				// its value is read as the number the host reported rather than pinned to one.
				const refusal = captureError(() => createLink(path, source))
				expect(refusal).toBeInstanceOf(Error)
				expect(refusal).toHaveProperty('code', 'EPERM')
				expect(refusal).toHaveProperty('syscall', 'symlink')
				expect(refusal).toHaveProperty('errno', expect.any(Number))

				expect(lstatSync(path, { throwIfNoEntry: false })).toBeUndefined()
				expect(readdirSync(root)).toStrictEqual(['source.txt'])
			} finally {
				rmSync(root, { force: true, recursive: true })
			}
		},
	)
})

describe('readInventory', () => {
	it.runIf(DIRECTORY_LINKS)(
		'refuses a named target whose intermediate link leaves the root',
		() => {
			const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-linked-escape-'))
			const root = join(parent, 'root')
			const outside = join(parent, 'outside')
			try {
				mkdirSync(root)
				mkdirSync(outside)
				writeFileSync(join(outside, 'file.txt'), 'outside')
				symlinkSync(outside, join(root, 'link'), 'junction')

				expect(() => readInventory(root, ['link/file.txt'])).toThrow(
					'Target outside root: link/file.txt',
				)
			} finally {
				rmSync(parent, { force: true, recursive: true })
			}
		},
	)

	it.runIf(DIRECTORY_LINKS)(
		'keys a named target through an intermediate link by its real path',
		() => {
			const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-linked-contained-'))
			try {
				mkdirSync(join(root, 'real'))
				writeFileSync(join(root, 'real', 'file.txt'), 'inside')
				symlinkSync(join(root, 'real'), join(root, 'link'), 'junction')

				expect(readInventory(root, ['link/file.txt'])).toStrictEqual({
					'real/file.txt': 'inside',
				})
			} finally {
				rmSync(root, { force: true, recursive: true })
			}
		},
	)

	it('accepts relative and absolute contained directories and refuses an absolute escape', () => {
		const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-targets-'))
		const root = join(parent, 'root')
		const source = join(root, 'src')
		const outside = join(parent, 'outside')
		try {
			mkdirSync(source, { recursive: true })
			mkdirSync(outside)
			writeFileSync(join(source, 'file.txt'), 'source')

			expect(readInventory(root, ['src'])).toStrictEqual({ 'src/file.txt': 'source' })
			expect(readInventory(root, [source])).toStrictEqual({ 'src/file.txt': 'source' })
			expect(() => readInventory(root, [outside])).toThrow(`Target outside root: ${outside}`)
		} finally {
			rmSync(parent, { force: true, recursive: true })
		}
	})

	it.runIf(DIRECTORY_LINKS)('validates the root when no directories are requested', () => {
		const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-empty-'))
		const root = join(parent, 'root')
		const linked = join(parent, 'linked')
		try {
			mkdirSync(root)
			symlinkSync(root, linked, 'junction')

			expect(readInventory(root, [])).toStrictEqual({})
			expect(() => readInventory(linked, [])).toThrow('Root is a symbolic link')
		} finally {
			rmSync(parent, { force: true, recursive: true })
		}
	})

	it.runIf(NATIVE_SEPARATOR_DIFFERS)(
		'keys a named target and a walked entry with forward slashes, never the host separator',
		() => {
			const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-separator-'))
			try {
				mkdirSync(join(root, 'alpha', 'beta'), { recursive: true })
				writeFileSync(join(root, 'alpha', 'beta', 'deep.txt'), 'deep')
				writeFileSync(join(root, 'alpha', 'near.txt'), 'near')

				// The walked door keys an entry the directory scan reached; the named door keys a
				// target the caller spelled with the host separator. Both convert.
				const walked = Object.keys(readInventory(root, ['.']))
				expect(walked).toStrictEqual(['alpha/beta/deep.txt', 'alpha/near.txt'])

				const named = Object.keys(readInventory(root, [join('alpha', 'beta', 'deep.txt')]))
				expect(named).toStrictEqual(['alpha/beta/deep.txt'])

				for (const key of [...walked, ...named]) expect(key).not.toContain(sep)
			} finally {
				rmSync(root, { force: true, recursive: true })
			}
		},
	)

	it('keeps a root-level __proto__ file as an own property', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-prototype-'))
		try {
			writeFileSync(join(root, '__proto__'), 'prototype')
			writeFileSync(join(root, 'control.txt'), 'control')

			const files = readInventory(root, ['.'])
			expect(Object.keys(files)).toStrictEqual(['__proto__', 'control.txt'])
			expect(Object.hasOwn(files, '__proto__')).toBe(true)
			expect(files['__proto__']).toBe('prototype')
			expect(files['control.txt']).toBe('control')
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	it.runIf(DIRECTORY_LINKS)('refuses a symlinked root while accepting the real directory', () => {
		const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-root-'))
		const root = join(parent, 'root')
		const linked = join(parent, 'linked')
		try {
			mkdirSync(root)
			writeFileSync(join(root, 'file.txt'), 'real')
			symlinkSync(root, linked, 'junction')

			expect(readInventory(pathToFileURL(root), ['.'])).toStrictEqual({ 'file.txt': 'real' })
			expect(() => readInventory(linked, ['.'])).toThrow('Root is a symbolic link')
		} finally {
			rmSync(parent, { force: true, recursive: true })
		}
	})

	it.runIf(DIRECTORY_LINKS)(
		'refuses a symlinked root supplied as a URL with a trailing slash',
		() => {
			const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-url-root-'))
			const root = join(parent, 'root')
			const linked = join(parent, 'linked')
			try {
				mkdirSync(root)
				writeFileSync(join(root, 'file.txt'), 'real')
				symlinkSync(root, linked, 'junction')

				const linkedUrl = pathToFileURL(`${linked}/`)
				expect(() => readInventory(linkedUrl, ['.'])).toThrow('Root is a symbolic link')
				expect(() => readInventory(linkedUrl, [])).toThrow('Root is a symbolic link')

				const rootUrl = pathToFileURL(`${root}/`)
				expect(readInventory(rootUrl, ['.'])).toStrictEqual({ 'file.txt': 'real' })
			} finally {
				rmSync(parent, { force: true, recursive: true })
			}
		},
	)

	it.runIf(FILE_LINKS)(
		'skips a symlinked file and includes the same path when it is a regular file',
		() => {
			const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-file-'))
			const root = join(parent, 'root')
			const target = join(parent, 'target.txt')
			const linked = join(root, 'linked.txt')
			try {
				mkdirSync(root)
				writeFileSync(join(root, 'file.txt'), 'inside')
				writeFileSync(target, 'outside')
				symlinkSync(target, linked, 'file')

				expect(Object.keys(readInventory(root, ['.']))).toStrictEqual(['file.txt'])
				rmSync(linked)
				writeFileSync(linked, 'regular')
				expect(Object.keys(readInventory(root, ['.']))).toStrictEqual(['file.txt', 'linked.txt'])
			} finally {
				rmSync(parent, { force: true, recursive: true })
			}
		},
	)

	it('sorts keys, filters extensions, and excludes exact paths', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-options-'))
		try {
			mkdirSync(join(root, 'alpha'))
			mkdirSync(join(root, 'zeta'))
			writeFileSync(join(root, 'alpha', 'z.ts'), 'z')
			writeFileSync(join(root, 'alpha', 'a.ts'), 'a')
			writeFileSync(join(root, 'alpha', 'skip.ts'), 'skip')
			writeFileSync(join(root, 'zeta', 'b.txt'), 'b')
			writeFileSync(join(root, 'zeta', 'c.ts'), 'c')

			const files = readInventory(root, ['.'], {
				exclude: ['alpha/skip.ts'],
				extensions: ['.ts'],
			})
			expect(Object.keys(files)).toStrictEqual(['alpha/a.ts', 'alpha/z.ts', 'zeta/c.ts'])
			expect(files).toStrictEqual({
				'alpha/a.ts': 'a',
				'alpha/z.ts': 'z',
				'zeta/c.ts': 'c',
			})
			expect(readInventory(root, ['.'], { extensions: [] })).toStrictEqual({})
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	it('excludes a directory and every file below it at both doors, on whole segments', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-excluded-directory-'))
		try {
			mkdirSync(join(root, 'included'))
			mkdirSync(join(root, 'excluded'))
			mkdirSync(join(root, 'excluded-other'))
			writeFileSync(join(root, 'included', 'file.ts'), 'included')
			writeFileSync(join(root, 'excluded', 'file.ts'), 'excluded')
			writeFileSync(join(root, 'excluded-other', 'file.ts'), 'sibling')

			// The walked door.
			expect(readInventory(root, ['.'], { exclude: ['excluded'] })).toStrictEqual({
				'excluded-other/file.ts': 'sibling',
				'included/file.ts': 'included',
			})

			// The named door: a target below an excluded key is excluded there too.
			expect(readInventory(root, ['excluded/file.ts'], { exclude: ['excluded'] })).toStrictEqual({})
			expect(readInventory(root, ['excluded'], { exclude: ['excluded'] })).toStrictEqual({})

			// The segment boundary. A raw string prefix would drop the sibling at both doors.
			expect(
				readInventory(root, ['excluded-other/file.ts'], { exclude: ['excluded'] }),
			).toStrictEqual({ 'excluded-other/file.ts': 'sibling' })
			expect(readInventory(root, ['excluded-other'], { exclude: ['excluded'] })).toStrictEqual({
				'excluded-other/file.ts': 'sibling',
			})
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	it('reads every exclusion spelling as one rule at both doors', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-exclusion-spelling-'))
		try {
			mkdirSync(join(root, 'src'))
			mkdirSync(join(root, 'src-other'))
			writeFileSync(join(root, 'src', 'file.ts'), 'source')
			writeFileSync(join(root, 'src-other', 'file.ts'), 'sibling')

			// The control: with no exclusion the whole population is read, so an empty result later
			// reports the rule rather than an empty fixture.
			expect(readInventory(root, ['.'])).toStrictEqual({
				'src-other/file.ts': 'sibling',
				'src/file.ts': 'source',
			})

			// A directory rule keeps its sibling, and its four spellings normalize to one rule at
			// the walked door and the named one alike.
			const kept = { 'src-other/file.ts': 'sibling' }
			expect(readInventory(root, ['.'], { exclude: ['src'] })).toStrictEqual(kept)
			expect(readInventory(root, ['.'], { exclude: ['src/'] })).toStrictEqual(kept)
			expect(readInventory(root, ['.'], { exclude: ['src//'] })).toStrictEqual(kept)
			expect(readInventory(root, ['.'], { exclude: ['./src'] })).toStrictEqual(kept)
			expect(readInventory(root, ['src/file.ts'], { exclude: ['src'] })).toStrictEqual({})
			expect(readInventory(root, ['src/file.ts'], { exclude: ['src/'] })).toStrictEqual({})
			expect(readInventory(root, ['src/file.ts'], { exclude: ['src//'] })).toStrictEqual({})
			expect(readInventory(root, ['src/file.ts'], { exclude: ['./src'] })).toStrictEqual({})

			// The two root spellings are the rule that drops everything, and they agree at both
			// doors, which is where they disagreed.
			expect(readInventory(root, ['.'], { exclude: [''] })).toStrictEqual({})
			expect(readInventory(root, ['.'], { exclude: ['.'] })).toStrictEqual({})
			expect(readInventory(root, ['src/file.ts'], { exclude: [''] })).toStrictEqual({})
			expect(readInventory(root, ['src/file.ts'], { exclude: ['.'] })).toStrictEqual({})
			expect(readInventory(root, ['src'], { exclude: [''] })).toStrictEqual({})
			expect(readInventory(root, ['src'], { exclude: ['.'] })).toStrictEqual({})
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	it('refuses a target outside the root', () => {
		const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-escape-'))
		const root = join(parent, 'root')
		try {
			mkdirSync(root)
			expect(() => readInventory(root, ['..'])).toThrow('Target outside root: ..')
		} finally {
			rmSync(parent, { force: true, recursive: true })
		}
	})

	it.runIf(DIRECTORY_LINKS)(
		'refuses a linked directory target while accepting a real file beside it',
		() => {
			const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-directory-'))
			const root = join(parent, 'root')
			try {
				mkdirSync(root)
				mkdirSync(join(root, 'real'))
				writeFileSync(join(root, 'file.txt'), 'file')
				symlinkSync(join(root, 'real'), join(root, 'linked'), 'junction')

				expect(() => readInventory(root, ['linked'])).toThrow('Target is a symbolic link: linked')
				expect(readInventory(root, ['file.txt'])).toStrictEqual({ 'file.txt': 'file' })
			} finally {
				rmSync(parent, { force: true, recursive: true })
			}
		},
	)

	it.runIf(FILE_LINKS)('refuses a linked file target while accepting its destination', () => {
		const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-file-target-link-'))
		const root = join(parent, 'root')
		try {
			mkdirSync(root)
			writeFileSync(join(root, 'file.txt'), 'file')
			symlinkSync(join(root, 'file.txt'), join(root, 'linked.txt'), 'file')

			expect(() => readInventory(root, ['linked.txt'])).toThrow(
				'Target is a symbolic link: linked.txt',
			)
			expect(readInventory(root, ['file.txt'])).toStrictEqual({ 'file.txt': 'file' })
		} finally {
			rmSync(parent, { force: true, recursive: true })
		}
	})

	it('includes a named file target regardless of the extension filter', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-file-target-'))
		try {
			mkdirSync(join(root, 'src'))
			writeFileSync(join(root, 'notes.md'), 'notes')
			writeFileSync(join(root, 'src', 'index.ts'), 'index')

			expect(readInventory(root, ['notes.md', 'src'], { extensions: ['.ts'] })).toStrictEqual({
				'notes.md': 'notes',
				'src/index.ts': 'index',
			})
			expect(Object.keys(readInventory(root, ['.'], { extensions: ['.ts'] }))).toStrictEqual([
				'src/index.ts',
			])
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	it('walks a named directory target under the extension filter', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-directory-target-'))
		try {
			mkdirSync(join(root, 'src', 'nested'), { recursive: true })
			writeFileSync(join(root, 'outside.ts'), 'outside')
			writeFileSync(join(root, 'src', 'index.ts'), 'index')
			writeFileSync(join(root, 'src', 'data.json'), 'data')
			writeFileSync(join(root, 'src', 'nested', 'deep.ts'), 'deep')

			expect(readInventory(root, ['src'], { extensions: ['.ts'] })).toStrictEqual({
				'src/index.ts': 'index',
				'src/nested/deep.ts': 'deep',
			})
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})

	it('refuses a root that is not a directory', () => {
		const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-root-file-'))
		const root = join(parent, 'file.txt')
		try {
			writeFileSync(root, 'file')
			expect(() => readInventory(root, ['.'])).toThrow('Root is not a directory')
		} finally {
			rmSync(parent, { force: true, recursive: true })
		}
	})

	it('uses the host filesystem case behavior without assuming it', () => {
		const root = mkdtempSync(join(tmpdir(), 'orkestrel-test-inventory-case-'))
		try {
			mkdirSync(join(root, 'mixed'))
			writeFileSync(join(root, 'mixed', 'file.txt'), 'case')
			const directory = existsSync(join(root, 'MIXED')) ? 'MIXED' : 'mixed'

			expect(readInventory(root, [directory])).toStrictEqual({ 'mixed/file.txt': 'case' })
		} finally {
			rmSync(root, { force: true, recursive: true })
		}
	})
})

describe('isRunning', () => {
	it('reports the process making the call', () => {
		expect(isRunning(process.pid)).toBe(true)
	})

	it('reports a child that has exited', async () => {
		const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
		const pid = requireValue(child.pid, 'the spawned child reported no process id')
		await once(child, 'exit')

		// The exited pid is read immediately, so the host has had no opportunity to hand it to
		// another process; a true answer here would mean the reader never consulted the host.
		expect(isRunning(pid)).toBe(false)
	})

	it('reports a pid the host refuses to accept, without throwing', () => {
		// `2 ** 31` is outside the signed 32-bit range Node accepts, so `process.kill` refuses it with
		// `ERR_INVALID_ARG_TYPE` rather than reporting on a process. The refusal is Node's own, so it
		// is the same on every host, and a total reader answers false instead of raising it.
		expect(isRunning(2 ** 31)).toBe(false)
	})

	it('reports pid 0, which names the caller process group on POSIX and the idle process on Windows', () => {
		expect(() => process.kill(0, 0)).not.toThrow()
		expect(isRunning(0)).toBe(true)
	})

	// Only a host that publishes each thread's state under `/proc/<pid>/task` can show these states.
	it.runIf(scanThreadStates(process.pid) !== undefined)(
		'reports a process whose leader thread has exited while another of its threads runs',
		{ timeout: 60_000 },
		async () => {
			// A thread only moves from live to exited, so one live before and after the call was live during it.
			const reading = await retryUntil(
				'a child exit read inside its leader-exited window',
				async () => {
					const child = spawn(process.execPath, ['-e', THREAD_EXIT_SOURCE], {
						stdio: ['pipe', 'pipe', 'ignore'],
					})
					const pid = requireValue(child.pid, 'the spawned child reported no process id')
					const exited = once(child, 'exit')
					try {
						const [line]: unknown[] = await once(createInterface({ input: child.stdout }), 'line')
						expect(line).toBe('ready')
						child.stdin.end()
						const window = await retryUntil(
							'the exiting child read inside its window or ended',
							() => {
								const before = scanThreadStates(pid)
								const answer = isRunning(pid)
								return { before, answer, after: scanThreadStates(pid) }
							},
							({ before, after }) =>
								(matchesExitWindow(pid, before) && matchesExitWindow(pid, after)) ||
								before === undefined ||
								Object.values(before).every((state) => state === 'Z' || state === 'X'),
							{ budget: 10_000, interval: 0 },
						)
						return { pid, ...window }
					} finally {
						child.kill('SIGKILL')
						await exited
					}
				},
				({ pid, before, after }) => matchesExitWindow(pid, before) && matchesExitWindow(pid, after),
				{ attempts: 20, budget: 50_000, interval: 0 },
			)

			expect(reading.answer).toBe(true)
		},
	)

	it.runIf(scanThreadStates(process.pid) !== undefined)(
		'reports an unreaped zombie whose every thread has exited',
		async () => {
			const parent = spawn(process.execPath, ['-e', ZOMBIE_SOURCE], {
				stdio: ['ignore', 'pipe', 'ignore'],
			})
			const exited = once(parent, 'exit')
			try {
				const [line]: unknown[] = await once(createInterface({ input: parent.stdout }), 'line')
				const pid = Number(line)
				// The leader reads Z while the child's other threads still run, so wait for every thread.
				await waitForCondition(
					'every thread of the unreaped child to read Z or X',
					() => {
						const states = scanThreadStates(pid)
						return (
							states?.[String(pid)] === 'Z' &&
							Object.values(states).every((state) => state === 'Z' || state === 'X')
						)
					},
					{ budget: 10_000 },
				)

				// A zombie still accepts signal 0, so only the table reading can report it exited.
				expect(() => process.kill(pid, 0)).not.toThrow()
				expect(isRunning(pid)).toBe(false)
			} finally {
				parent.kill('SIGKILL')
				await exited
			}
		},
	)
})

describe('waitForSocketClose', () => {
	it('resolves for a socket that has already closed', async () => {
		const loopback = await createLoopback(createHTTPServer())
		const client = connect(loopback.port, '127.0.0.1')
		client.on('error', () => {})
		try {
			await once(client, 'connect')
			client.destroy()
			await once(client, 'close')
			expect(client.closed).toBe(true)

			// The budget is the control: a wait that listened for a `close` already emitted would
			// reject 25ms later instead of resolving.
			await expect(waitForSocketClose(client, { budget: 25 })).resolves.toBeUndefined()
		} finally {
			client.destroy()
			await loopback.destroy()
		}
	})

	it('resolves when the peer ends the connection', async () => {
		const loopback = await createLoopback(createNetServer((socket) => socket.end()))
		const client = connect(loopback.port, '127.0.0.1')
		const closes = createRecorder<[hadError: boolean]>()
		client.on('close', closes.handler)
		try {
			await waitForSocketClose(client, { budget: 1000 })

			expect(client.destroyed).toBe(true)
			expect(closes.calls).toStrictEqual([[false]])
		} finally {
			client.destroy()
			await loopback.destroy()
		}
	})

	it('waits past a peer reset and resolves on the close that follows it', async () => {
		const loopback = await createLoopback(createNetServer((socket) => socket.resetAndDestroy()))
		const client = connect(loopback.port, '127.0.0.1')
		const errors = createRecorder<[error: Error]>()
		const closes = createRecorder<[hadError: boolean]>()
		client.on('error', errors.handler)
		client.on('close', closes.handler)
		try {
			await waitForSocketClose(client, { budget: 1000 })

			// The reset really happened, so the preceding resolution came from waiting past it rather
			// than from a connection that ended cleanly.
			expect(errors.count).toBe(1)
			expect(errors.calls[0]?.[0]).toHaveProperty('code', 'ECONNRESET')
			expect(closes.calls).toStrictEqual([[true]])
		} finally {
			client.destroy()
			await loopback.destroy()
		}
	})

	it('rejects a socket error that is not a reset', async () => {
		const loopback = await createLoopback(createHTTPServer())
		const client = connect(loopback.port, '127.0.0.1')
		const refusal = new Error('the host refused the stream')
		try {
			const wait = waitForSocketClose(client, { budget: 1000 })
			client.destroy(refusal)

			await expect(wait).rejects.toBe(refusal)
		} finally {
			client.destroy()
			await loopback.destroy()
		}
	})

	it('rejects when the socket stays open past the budget', async () => {
		const loopback = await createLoopback(createHTTPServer())
		const client = connect(loopback.port, '127.0.0.1')
		client.on('error', () => {})
		try {
			await once(client, 'connect')

			await expect(waitForSocketClose(client, { budget: 25 })).rejects.toThrow(
				'Socket did not close within 25ms',
			)
			expect(client.closed).toBe(false)
		} finally {
			client.destroy()
			await loopback.destroy()
		}
	})

	it('removes both listeners after it rejects and after it resolves', async () => {
		const loopback = await createLoopback(createHTTPServer())
		const client = connect(loopback.port, '127.0.0.1')
		client.on('error', () => {})
		try {
			await once(client, 'connect')
			const closes = client.listenerCount('close')
			const errors = client.listenerCount('error')

			await expect(waitForSocketClose(client, { budget: 25 })).rejects.toThrow(
				'Socket did not close within 25ms',
			)
			expect(client.listenerCount('close')).toBe(closes)
			expect(client.listenerCount('error')).toBe(errors)

			const wait = waitForSocketClose(client, { budget: 1000 })
			client.destroy()
			await wait

			expect(client.listenerCount('close')).toBe(closes)
			expect(client.listenerCount('error')).toBe(errors)
		} finally {
			client.destroy()
			await loopback.destroy()
		}
	})

	it('rejects with the abort reason, before and during the wait', async () => {
		const loopback = await createLoopback(createHTTPServer())
		const client = connect(loopback.port, '127.0.0.1')
		const reason = new Error('the caller stopped waiting')
		client.on('error', () => {})
		try {
			await once(client, 'connect')
			const controller = new AbortController()
			const wait = waitForSocketClose(client, { budget: 1000, signal: controller.signal })
			controller.abort(reason)
			await expect(wait).rejects.toBe(reason)

			// A signal already aborted refuses before either listener is attached, so the counts
			// that follow are what they were before the call.
			const closes = client.listenerCount('close')
			await expect(waitForSocketClose(client, { signal: AbortSignal.abort(reason) })).rejects.toBe(
				reason,
			)
			expect(client.listenerCount('close')).toBe(closes)
		} finally {
			client.destroy()
			await loopback.destroy()
		}
	})

	it('refuses a budget and an interval that are not finite and non-negative', async () => {
		const loopback = await createLoopback(createHTTPServer())
		const client = connect(loopback.port, '127.0.0.1')
		client.on('error', () => {})
		try {
			await expect(waitForSocketClose(client, { budget: Number.NaN })).rejects.toThrow(
				'Socket budget must be finite and non-negative',
			)
			await expect(waitForSocketClose(client, { budget: -1 })).rejects.toThrow(
				'Socket budget must be finite and non-negative',
			)
			await expect(
				waitForSocketClose(client, { interval: Number.POSITIVE_INFINITY }),
			).rejects.toThrow('Socket interval must be finite and non-negative')
			await expect(waitForSocketClose(client, { interval: -1 })).rejects.toThrow(
				'Socket interval must be finite and non-negative',
			)
		} finally {
			client.destroy()
			await loopback.destroy()
		}
	})
})

describe('destroyScratch', () => {
	it('destroys the allocation on its first attempt, taking no retry delay', async () => {
		const scratch = createScratch({ files: { 'nested/file.txt': 'file' } })
		const start = performance.now()

		await destroyScratch(scratch, { budget: 5000, interval: 1000 })

		// One retry costs the whole interval, so an elapsed reading below it is what proves
		// `destroy()` was called once and the loop was left immediately.
		expect(performance.now() - start).toBeLessThan(1000)
		expect(existsSync(scratch.path)).toBe(false)
	})

	// The following hold is a permission hold, so it forms only where the host enforces the permission.
	// `PERMISSION_HOLD_REFUSES_REMOVAL` records whether it did, attempted for real at load. The
	// Windows case beneath it holds the allocation the one way that host refuses a removal for.
	it.runIf(PERMISSION_HOLD_REFUSES_REMOVAL)(
		'rejects when a permission hold outlasts the budget, and destroys the allocation once it lifts',
		async () => {
			const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-destroy-held-'))
			const scratch = createScratch({ parent, prefix: 'held-' })
			try {
				chmodSync(parent, 0o500)

				const rejection: unknown = await destroyScratch(scratch, {
					budget: 60,
					interval: 20,
				}).catch((error: unknown) => error)

				expect(rejection).toBeInstanceOf(Error)
				expect(rejection).toHaveProperty(
					'message',
					'Scratch directory was not destroyed within 60ms',
				)
				// A `code` is the host's own signature; nothing this package throws carries one.
				expect(rejection).toHaveProperty('cause', expect.any(Error))
				expect(rejection).toHaveProperty(['cause', 'code'], expect.any(String))
				expect(existsSync(scratch.path)).toBe(true)

				const release = setTimeout(() => chmodSync(parent, 0o700), 60)
				try {
					await destroyScratch(scratch, { budget: 5000, interval: 20 })
				} finally {
					clearTimeout(release)
				}

				expect(existsSync(scratch.path)).toBe(false)
			} finally {
				chmodSync(parent, 0o700)
				rmSync(parent, { force: true, recursive: true })
			}
		},
	)

	it.runIf(process.platform === 'win32')(
		'rejects when a live process holds the allocation past the budget, and destroys it once the process exits',
		async () => {
			const scratch = createScratch({ prefix: 'orkestrel-test-destroy-held-' })
			const child = spawn(process.execPath, ['-e', HOLD_CWD], {
				cwd: scratch.path,
				stdio: ['ignore', 'pipe', 'ignore'],
			})
			try {
				// The child is provably alive and holding the directory after it has spoken, so the
				// following rejection is the hold rather than luck of timing.
				await once(child.stdout, 'data')

				const rejection: unknown = await destroyScratch(scratch, {
					budget: 60,
					interval: 20,
				}).catch((error: unknown) => error)

				expect(rejection).toBeInstanceOf(Error)
				expect(rejection).toHaveProperty(
					'message',
					'Scratch directory was not destroyed within 60ms',
				)
				// A `code` is the host's own signature; nothing this package throws carries one.
				expect(rejection).toHaveProperty('cause', expect.any(Error))
				expect(rejection).toHaveProperty(['cause', 'code'], expect.any(String))
				expect(existsSync(scratch.path)).toBe(true)

				// `removeTree` already outlasts about a second of this refusal inside one attempt, so
				// the release lands past that second and the retry here is what covers the rest.
				const release = setTimeout(() => child.kill(), 1200)
				try {
					await destroyScratch(scratch, { budget: 20_000, interval: 25 })
				} finally {
					clearTimeout(release)
				}

				expect(existsSync(scratch.path)).toBe(false)
			} finally {
				// The preceding release usually kills the child, and `exit` has then already been
				// emitted; awaiting it again would wait for an event that never comes twice.
				await cleanupHeldProcess(child, scratch.path)
			}
		},
		// Each refused attempt costs `removeTree`'s own second of retries, and this case needs three
		// of them, so the budget is sized from that rather than from an ordinary test's cost.
		30_000,
	)

	it('refuses a signal that is already aborted, before it attempts anything', async () => {
		const scratch = createScratch()
		const reason = new Error('the caller stopped waiting')
		try {
			await expect(destroyScratch(scratch, { signal: AbortSignal.abort(reason) })).rejects.toBe(
				reason,
			)

			expect(existsSync(scratch.path)).toBe(true)
		} finally {
			scratch.destroy()
		}
	})

	it('refuses a budget and an interval that are not finite and non-negative', async () => {
		const scratch = createScratch()
		try {
			await expect(destroyScratch(scratch, { budget: Number.NaN })).rejects.toThrow(
				'Scratch budget must be finite and non-negative',
			)
			await expect(destroyScratch(scratch, { budget: -1 })).rejects.toThrow(
				'Scratch budget must be finite and non-negative',
			)
			await expect(destroyScratch(scratch, { interval: Number.POSITIVE_INFINITY })).rejects.toThrow(
				'Scratch interval must be finite and non-negative',
			)
			await expect(destroyScratch(scratch, { interval: -1 })).rejects.toThrow(
				'Scratch interval must be finite and non-negative',
			)

			// Every refusal answers before the first attempt, so the allocation is still standing.
			expect(existsSync(scratch.path)).toBe(true)
		} finally {
			scratch.destroy()
		}
	})

	it('rejects immediately when the abort signal fires during a retry interval', async () => {
		const backing = createScratch()
		const calls = createRecorder<[]>()
		const controller = new AbortController()
		const reason = new Error('scratch abort mid-sleep')
		const started = performance.now()
		setTimeout(() => controller.abort(reason), 10)
		try {
			const outcome = await captureProduction(() =>
				destroyScratch(
					{
						...backing,
						destroy: () => {
							calls.handler()
							throw new Error('busy')
						},
					},
					{
						budget: 5_000,
						interval: 2_000,
						signal: controller.signal,
					},
				),
			)
			const caught = outcome.status === 'fulfilled' ? undefined : outcome.reason

			expect(caught).toBe(reason)
			expect(calls.count).toBe(1)
			expect(performance.now() - started).toBeLessThan(500)
		} finally {
			backing.destroy()
		}
	})
})

describe('requestUpgrade', () => {
	// A server that upgrades keeps the socket it took: the connection is detached from the HTTP
	// server, so `LoopbackInterface.destroy`'s `closeAllConnections` never reaches it and
	// `server.close` waits on it forever. Every following fixture therefore records what its upgrade
	// handler took and destroys it itself.
	it('reports the protocol a server selects when it claims the upgrade', async () => {
		const detached: Duplex[] = []
		const server = createHTTPServer((_request, response) => {
			response.statusCode = 500
			response.end('the plain handler must not answer an upgrade request')
		})
		server.on('upgrade', (_request, socket) => {
			detached.push(socket)
			socket.write(
				'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: chat\r\n\r\n',
			)
		})
		const loopback = await createLoopback(server)
		try {
			// The offered list carries two tokens and the server selects one, so the reported
			// protocol is the server's choice rather than an echo of what was asked for.
			await expect(
				requestUpgrade(loopback.port, { path: '/socket', protocols: ['chat', 'echo'] }),
			).resolves.toStrictEqual({ claimed: true, protocol: 'chat' })

			// The upgrade handler answered, so the preceding plain handler did not.
			expect(detached.length).toBe(1)
		} finally {
			for (const socket of detached) socket.destroy()
			await loopback.destroy()
		}
	})

	it('claims the upgrade with no protocol when the server selects none', async () => {
		const detached: Duplex[] = []
		const server = createHTTPServer((_request, response) => response.end('unused'))
		server.on('upgrade', (_request, socket) => {
			detached.push(socket)
			socket.write(
				'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
			)
		})
		const loopback = await createLoopback(server)
		try {
			// A claimed upgrade that selected nothing is the case that keeps `claimed` from being
			// read off the protocol: absence here means "selected none", not "did not upgrade".
			await expect(requestUpgrade(loopback.port)).resolves.toStrictEqual({
				claimed: true,
				protocol: undefined,
			})
		} finally {
			for (const socket of detached) socket.destroy()
			await loopback.destroy()
		}
	})

	it('reports the status a server answers when it refuses the upgrade', async () => {
		const paths = createRecorder<[path: string | undefined]>()
		const server = createHTTPServer((request, response) => {
			paths.handler(request.url)
			response.statusCode = 426
			response.end('this server upgrades nothing')
		})
		const loopback = await createLoopback(server)
		try {
			await expect(requestUpgrade(loopback.port, { path: '/refused' })).resolves.toStrictEqual({
				claimed: false,
				status: 426,
			})

			// The plain handler really answered, and it answered the path the options named.
			expect(paths.calls).toStrictEqual([['/refused']])
		} finally {
			await loopback.destroy()
		}
	})

	it('rejects with a message naming the port and path when the server never answers', async () => {
		// The server takes the upgrade and writes nothing back, which is the case the budget exists
		// for: the request was delivered, so no transport error arrives, and the `upgrade`,
		// `response`, and `error` events all stay silent for as long as the caller waits.
		const detached: Duplex[] = []
		const server = createHTTPServer((_request, response) => response.end('unused'))
		server.on('upgrade', (_request, socket) => {
			detached.push(socket)
		})
		const silent = await createLoopback(server)
		try {
			const rejection: unknown = await requestUpgrade(silent.port, {
				budget: 50,
				path: '/socket',
			}).catch((error: unknown) => error)

			expect(rejection).toBeInstanceOf(Error)
			// The port and the path are what tell a caller which wait ended, so both are read out of
			// the message rather than matched as one fixed sentence.
			expect(rejection).toHaveProperty('message', expect.stringContaining(String(silent.port)))
			expect(rejection).toHaveProperty('message', expect.stringContaining('/socket'))

			// The server really took the request, so the wait ended on the budget rather than on a
			// connection that was never made.
			expect(detached.length).toBe(1)

			// The budget is a settlement path like the others, so it releases the client socket
			// like the others. The fixture still holds the socket its upgrade handler took, so the
			// reading clears only when the client end is gone and that server end is what remains.
			await waitForCondition(
				'only the socket the fixture still holds is left open',
				() => countSocketHandles() === detached.length,
				{ budget: 1000 },
			)
		} finally {
			for (const socket of detached) socket.destroy()
			await silent.destroy()
		}
	})

	it('rejects with the abort reason, before and during the wait', async () => {
		const detached: Duplex[] = []
		const server = createHTTPServer((_request, response) => response.end('unused'))
		server.on('upgrade', (_request, socket) => {
			detached.push(socket)
		})
		const silent = await createLoopback(server)
		const reason = new Error('the caller stopped waiting')
		try {
			const controller = new AbortController()
			const pending = requestUpgrade(silent.port, { budget: 1000, signal: controller.signal })
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)

			// An already-aborted signal refuses before the request is made, so the rejection is the
			// caller's reason rather than anything the transport produced.
			await expect(requestUpgrade(silent.port, { signal: AbortSignal.abort(reason) })).rejects.toBe(
				reason,
			)
		} finally {
			for (const socket of detached) socket.destroy()
			await silent.destroy()
		}
	})

	it('refuses a budget and an interval that are not finite and non-negative', async () => {
		const loopback = await createLoopback(createHTTPServer())
		try {
			// A bound is read before anything is sent, so these refusals need no answering server.
			await expect(requestUpgrade(loopback.port, { budget: Number.NaN })).rejects.toThrow(
				'Upgrade budget must be finite and non-negative',
			)
			await expect(requestUpgrade(loopback.port, { budget: -1 })).rejects.toThrow(
				'Upgrade budget must be finite and non-negative',
			)
			await expect(requestUpgrade(loopback.port, { interval: Number.NaN })).rejects.toThrow(
				'Upgrade interval must be finite and non-negative',
			)
			await expect(requestUpgrade(loopback.port, { interval: -1 })).rejects.toThrow(
				'Upgrade interval must be finite and non-negative',
			)
		} finally {
			await loopback.destroy()
		}
	})

	it('rejects with the transport error when nothing listens on the port', async () => {
		const loopback = await createLoopback(createHTTPServer())
		const port = loopback.port
		await loopback.destroy()

		const rejection: unknown = await requestUpgrade(port).catch((error: unknown) => error)

		expect(rejection).toBeInstanceOf(Error)
		// A `code` is the host's own signature; nothing this package throws carries one.
		expect(rejection).toHaveProperty('code', 'ECONNREFUSED')
	})

	it('releases the client socket on the claimed, refused, and rejected paths', async () => {
		const detached: Duplex[] = []
		const ends = createRecorder<[]>()
		const server = createHTTPServer((_request, response) => response.end('unused'))
		server.on('upgrade', (_request, socket) => {
			detached.push(socket)
			socket.on('end', ends.handler)
			socket.write(
				'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
			)
		})
		const upgrade = await createLoopback(server)
		// No `upgrade` listener, so Node routes the same request to the plain handler and this
		// server drives the refused path while the preceding one drives the claimed path.
		const refusal = await createLoopback(
			createHTTPServer((_request, response) => {
				response.statusCode = 426
				response.end('this server upgrades nothing')
			}),
		)
		const released = await createLoopback(createHTTPServer())
		const port = released.port
		await released.destroy()
		try {
			// The cases before this one leave sockets draining, so the floor is established by
			// waiting for them to finish rather than by reading a number that is still falling.
			await waitForCondition(
				'every socket the earlier cases opened has drained',
				() => countSocketHandles() === 0,
				{ budget: 1000 },
			)

			const claimed = await requestUpgrade(upgrade.port, { path: '/socket' })
			const refused = await requestUpgrade(refusal.port)
			const rejection: unknown = await requestUpgrade(port).catch((error: unknown) => error)

			// All three paths were really driven, so the following release covers each of them rather
			// than one path taken three times.
			expect([claimed.claimed, refused.claimed]).toStrictEqual([true, false])
			expect(rejection).toBeInstanceOf(Error)

			// The peer's own reading of the claimed path: an upgraded socket is detached from the
			// request and outlives it, so the server end sees `end` only where the helper destroyed
			// the client end itself.
			await waitForCondition(
				'the upgraded server end saw the client end close',
				() => ends.count === 1,
				{ budget: 1000 },
			)

			// The fixture deliberately still holds the socket its upgrade handler took, so this
			// reading clears only when every client socket the three calls opened is gone and that
			// one server socket is what remains. A pooled or undestroyed client socket keeps a
			// runner's event loop from draining after the suite finishes, and shows up here.
			expect(detached.length).toBe(1)
			await waitForCondition(
				'only the socket the fixture still holds is left open',
				() => countSocketHandles() === detached.length,
				{ budget: 1000 },
			)
		} finally {
			for (const socket of detached) socket.destroy()
			await upgrade.destroy()
			await refusal.destroy()
		}
	})
})

describe('host capability probes', () => {
	describe.for(HOST_PROBES)('%s', ([, probe]) => {
		it('answers this host with a boolean', () => {
			expect(typeof probe()).toBe('boolean')
		})

		it('allocates below the host temporary directory and leaves nothing there', () => {
			const owned = createScratch({ prefix: 'orkestrel-test-residue-' })
			// `os.tmpdir()` resolves against whichever temporary-directory variable its platform reads
			// first, so pointing the whole set at an owned empty directory is what makes the residue
			// reading exact rather than a guess about which entry under the real temporary directory
			// belonged to this call. A scratch path carries no trailing separator and `os.tmpdir()`
			// strips one, so the equality holds on either platform.
			const restore = overrideTemporaryDirectory(owned.path)
			try {
				expect(tmpdir()).toBe(owned.path)

				probe()

				expect(owned.names()).toStrictEqual([])
			} finally {
				restore()
				owned.destroy()
			}
		})

		it('raises a failure to allocate rather than reading it as a refusal', () => {
			const owned = createScratch({ prefix: 'orkestrel-test-missing-tmpdir-' })
			const missing = join(owned.path, 'absent')
			// This is the control for the preceding residue case: with every temporary-directory
			// variable pointed at a path that does not exist, allocation beneath a missing parent
			// throws `ENOENT` on win32 and POSIX alike. A probe that ignored `os.tmpdir()` would
			// answer `false` here, and the residue case would then be reading an empty directory
			// nothing had ever allocated in.
			const restore = overrideTemporaryDirectory(missing)
			try {
				const failure = captureError(probe)

				expect(failure).toBeInstanceOf(Error)
				expect(failure).toHaveProperty('code', 'ENOENT')
			} finally {
				restore()
				owned.destroy()
			}
		})
	})

	it('`supportsCase` reads case folding, on a pair of names differing only by case', () => {
		const upper = 'Cased'
		const lower = 'cased'
		const owned = createScratch({ prefix: 'orkestrel-test-case-control-' })
		try {
			// The subject has to differ by case and by nothing else, or the following reading is true on
			// every host and answers nothing about folding.
			expect(upper).not.toBe(lower)
			expect(upper.toLowerCase()).toBe(lower)

			owned.write(upper, 'written')

			// A second mechanism that can disagree with the probe's: the probe compares contents
			// after two writes, while this asks the host to resolve a name that was never created.
			expect(supportsCase()).toBe(!owned.has(lower))

			// The control for that lookup: it finds the name that was written and refuses one that
			// was not, so a `false` from it is an answer rather than a lookup that never works.
			expect(owned.has(upper)).toBe(true)
			expect(owned.has(`${upper}Extra`)).toBe(false)
		} finally {
			owned.destroy()
		}
	})

	it('`supportsMode` reads whether a bit is stored, not whether it is enforced', () => {
		const parent = mkdtempSync(join(tmpdir(), 'orkestrel-test-mode-control-'))
		try {
			mkdirSync(join(parent, 'held'))
			chmodSync(parent, 0o500)
			const stored = (statSync(parent).mode & 0o777) === 0o500

			// The two readings come apart on a root POSIX host, which stores every bit faithfully
			// and is exempt from the check the bits describe. That is why the permission-hold case earlier
			// probes the refusal instead of reading `supportsMode`.
			expect(supportsMode()).toBe(stored)

			// The prediction the distinction earns: a host that stores the bit refuses the removal
			// for every user except uid 0, and a host that stores nothing refuses nothing. The
			// stored reading and the user id are read outside the hold probe, so this assertion
			// fails wherever the probe's answer and that prediction come apart.
			expect(PERMISSION_HOLD_REFUSES_REMOVAL).toBe(stored && process.getuid?.() !== 0)
		} finally {
			chmodSync(parent, 0o700)
			rmSync(parent, { force: true, recursive: true })
		}
	})
})

describe('chooseFiles', () => {
	it('observes a real chooser on each selection and removes its observers', async () => {
		const fixture = await createChooserFixture()
		try {
			const choosers = createRecorder()
			fixture.page.on('filechooser', choosers.handler)
			const listeners = readChooserListeners(fixture.page, 'filechooser')
			const closeListeners = readChooserListeners(fixture.page, 'close')
			const request = { selector: fixture.duplicate, files: [] }
			await expect(chooseFiles(fixture, request)).rejects.toThrow('strict mode violation')
			expect(readChooserListeners(fixture.page, 'filechooser')).toBe(listeners)
			for (const files of [[{ name: 'a.txt', mime: 'text/plain', bytes: [65] }], []]) {
				await chooseFiles(fixture, { selector: fixture.selector, files })
				expect(readChooserListeners(fixture.page, 'filechooser')).toBe(listeners)
				expect(readChooserListeners(fixture.page, 'close')).toBe(closeListeners)
			}
			expect(choosers.count).toBe(2)
		} finally {
			await fixture.browser.close()
		}
	})

	it('releases observers after a missing chooser, a wrong chooser, and a blocked native click', async () => {
		const fixture = await createChooserFixture()
		try {
			const input = fixture.iframe.getByLabel('Attachments')
			const listeners = readChooserListeners(fixture.page, 'filechooser')
			const closeListeners = readChooserListeners(fixture.page, 'close')
			await input.evaluate((element) =>
				element.addEventListener('click', (event) => event.preventDefault(), { once: true }),
			)
			await expect(
				chooseFiles(fixture, { selector: fixture.selector, files: [], budget: 150 }),
			).rejects.toThrow('was not delivered')
			expect(readChooserListeners(fixture.page, 'filechooser')).toBe(listeners)
			expect(readChooserListeners(fixture.page, 'close')).toBe(closeListeners)
			await input.evaluate((element) =>
				element.addEventListener(
					'click',
					(event) => {
						event.preventDefault()
						const other = element.ownerDocument.querySelectorAll('input')[1]
						if (other === undefined) throw new Error('Missing other input')
						other.showPicker()
					},
					{ once: true },
				),
			)
			await expect(chooseFiles(fixture, { selector: fixture.selector, files: [] })).rejects.toThrow(
				'belongs to a different input',
			)
			expect(readChooserListeners(fixture.page, 'filechooser')).toBe(listeners)
			expect(readChooserListeners(fixture.page, 'close')).toBe(closeListeners)
			await input.evaluate((element) => element.setAttribute('disabled', ''))
			await expect(
				chooseFiles(fixture, { selector: fixture.selector, files: [], budget: 150 }),
			).rejects.toThrow(/Timeout|was not delivered/u)
			expect(readChooserListeners(fixture.page, 'filechooser')).toBe(listeners)
			expect(readChooserListeners(fixture.page, 'close')).toBe(closeListeners)
		} finally {
			await fixture.browser.close()
		}
	})

	it('releases pending observers when the page is destroyed', async () => {
		const fixture = await createChooserFixture()
		try {
			const input = fixture.iframe.getByLabel('Attachments')
			const listeners = readChooserListeners(fixture.page, 'filechooser')
			await input.evaluate((element) =>
				element.addEventListener('click', (event) => {
					event.preventDefault()
					console.log('chooser-clicked')
				}),
			)
			const clicked = fixture.page.waitForEvent('console', {
				predicate: (message) => message.text() === 'chooser-clicked',
				timeout: 1000,
			})
			const choice = chooseFiles(fixture, { selector: fixture.selector, files: [] })
			const rejected = choice.catch((error: unknown) => error)
			await clicked
			await fixture.page.close()
			expect(await rejected).toMatchObject({
				message: 'Page closed before the native file chooser opened',
			})
			expect(readChooserListeners(fixture.page, 'filechooser')).toBe(listeners)
		} finally {
			await fixture.browser.close()
		}
	})

	it('refuses invalid bytes and an unbounded provider wait before activation', async () => {
		const fixture = await createChooserFixture()
		try {
			const events = createRecorder()
			fixture.page.on('filechooser', events.handler)
			await expect(
				chooseFiles(fixture, {
					selector: fixture.selector,
					files: [{ name: 'bad', mime: '', bytes: [256] }],
				}),
			).rejects.toThrow('Fixture file bytes')
			await expect(
				chooseFiles(fixture, { selector: fixture.selector, files: [], budget: 0 }),
			).rejects.toThrow('budget must be positive')
			await expect(
				chooseFiles(fixture, { selector: fixture.selector, files: [], keyboard: true }),
			).rejects.toThrow('lost keyboard focus')
			expect(events.count).toBe(0)
			expect(fixture.page.isClosed()).toBe(false)
		} finally {
			await fixture.browser.close()
		}
	})
})

describe('normalizeProgressPath', () => {
	const root = resolve(tmpdir(), 'progress-root')

	it('returns a path inside the root relative to it with forward slashes', () => {
		expect(normalizeProgressPath(join(root, 'tests', 'a.test.ts'), root)).toBe('tests/a.test.ts')
	})

	it('reads a Vite /@fs/ path as the absolute path it names', () => {
		const file = join(root, 'tests', 'a.test.ts').replaceAll('\\', '/')
		const vite = file.startsWith('/') ? `/@fs${file}` : `/@fs/${file}`
		expect(normalizeProgressPath(vite, root)).toBe('tests/a.test.ts')
	})

	it('keeps the drive a Vite /@fs/ path names without a root slash', () => {
		expect(normalizeProgressPath('/@fs/C:/work/tests/a.test.ts', 'C:/work')).toBe('tests/a.test.ts')
		expect(normalizeProgressPath('/@fs/c:/work/tests/a.test.ts', 'c:/work')).toBe('tests/a.test.ts')
	})

	it('returns a path outside the root unchanged', () => {
		const outside = join(tmpdir(), 'elsewhere', 'b.ts')
		expect(normalizeProgressPath(outside, root)).toBe(outside)
		expect(normalizeProgressPath(root, join(root, 'tests'))).toBe(root)
	})
})

describe('extractProgressError', () => {
	const root = resolve(tmpdir(), 'progress-root')

	it('keeps the name, the first message line, and the first frame outside node_modules', () => {
		expect(
			extractProgressError(
				{
					name: 'AssertionError',
					message: 'expected 1 to be 2\r\n- Expected\n+ Received',
					stacks: [
						{
							method: 'run',
							file: join(root, 'node_modules', 'vitest', 'index.js'),
							line: 1,
							column: 1,
						},
						{ method: '', file: join(root, 'tests', 'a.test.ts'), line: 4, column: 9 },
					],
				},
				root,
			),
		).toEqual({ message: 'AssertionError: expected 1 to be 2', location: 'tests/a.test.ts:4:9' })
	})

	it('names an unnamed error Error and strips terminal colour codes', () => {
		expect(extractProgressError({ message: '\u001b[31mred\u001b[39m text' }, root)).toEqual({
			message: 'Error: red text',
		})
	})

	it('caps the message and falls back to the first frame when every frame is in node_modules', () => {
		const error = extractProgressError(
			{
				message: 'x'.repeat(500),
				stacks: [
					{ method: '', file: join(root, 'node_modules', 'a.js'), line: 2, column: 3 },
					{ method: '', file: join(root, 'node_modules', 'b.js'), line: 5, column: 6 },
				],
			},
			root,
		)
		expect(error.message).toHaveLength(300)
		expect(error.location).toBe('node_modules/a.js:2:3')
	})

	it('omits the location when the error carries no parsed stack', () => {
		const error = extractProgressError({ name: 'TypeError', message: 'broken', stacks: [] }, root)
		expect(error).toEqual({ message: 'TypeError: broken' })
		expect(Object.hasOwn(error, 'location')).toBe(false)
		expect(Object.hasOwn(error, 'cause')).toBe(false)
		expect(Object.hasOwn(error, 'diff')).toBe(false)
	})

	it('extracts serialized cause message and cause location fallback when outer stacks sit in node_modules', () => {
		const error = extractProgressError(
			{
				name: 'Error',
				message: 'Failed to import test file tests/isolation.test.ts',
				stacks: [
					{
						method: 'import',
						file: join(root, 'node_modules', 'vitest', 'run.js'),
						line: 1,
						column: 1,
					},
				],
				cause: {
					name: 'Error',
					message: 'The tester page is not cross-origin isolated\nsecond line',
					stacks: [
						{ method: 'boot', file: join(root, 'tests', 'setupIsolation.ts'), line: 18, column: 3 },
					],
				},
			},
			root,
		)
		expect(error).toStrictEqual({
			message: 'Error: Failed to import test file tests/isolation.test.ts',
			location: 'tests/setupIsolation.ts:18:3',
			cause: 'Error: The tester page is not cross-origin isolated',
		})
	})

	it('extracts and caps diffs, falls back to expected and actual, and strips control codes', () => {
		const manyLines = Array.from({ length: 45 }, (_, index) => `+ line ${index + 1}`).join('\r\n')
		const capped = extractProgressError(
			{
				message: 'AssertionError',
				diff: `\u001b[32m${manyLines}\u001b[39m\n\n`,
			},
			root,
		)
		expect(capped.diff).not.toContain('\r')
		expect(capped.diff).not.toContain('\u001b[')
		expect(capped.diff).toContain('+ line 40')
		expect(capped.diff).toContain('... (+5 lines)')
		expect(capped.diff).not.toContain('+ line 41')

		const fallback = extractProgressError(
			{
				message: 'expected match',
				expected: '{ bare: true }',
				actual: '{ bare: false }',
			},
			root,
		)
		expect(fallback.diff).toBe('- Expected\n{ bare: true }\n+ Received\n{ bare: false }')

		const characterCapped = extractProgressError(
			{
				message: 'long diff',
				diff: 'x'.repeat(3_000),
			},
			root,
		)
		expect(characterCapped.diff).toHaveLength(2_400)
	})
})

describe('matchesPlannedCase', () => {
	it('plans a case whose mode is run or only and no other', () => {
		expect(matchesPlannedCase({ options: { mode: 'run' } })).toBe(true)
		expect(matchesPlannedCase({ options: { mode: 'only' } })).toBe(true)
		expect(matchesPlannedCase({ options: { mode: 'skip' } })).toBe(false)
		expect(matchesPlannedCase({ options: { mode: 'todo' } })).toBe(false)
	})
})

describe('matchesProgressReporter', () => {
	it('keys the brand under the registered package-scoped symbol', () => {
		expect(PROGRESS_BRAND).toBe(Symbol.for('@orkestrel/test.ProgressReporter'))
	})

	it('recognizes a reporter and a value another copy branded, and refuses every look-alike', () => {
		const reporter = new ProgressReporter()
		const copy = {}
		Object.defineProperty(copy, Symbol.for('@orkestrel/test.ProgressReporter'), { value: copy })
		const borrowed = { [Symbol.for('@orkestrel/test.ProgressReporter')]: reporter }
		const { proxy: revoked, revoke } = Proxy.revocable({}, {})
		revoke()
		expect(matchesProgressReporter(reporter)).toBe(true)
		expect(matchesProgressReporter(copy)).toBe(true)
		expect(Object.getOwnPropertyDescriptor(reporter, PROGRESS_BRAND)).toEqual({
			value: reporter,
			writable: false,
			enumerable: false,
			configurable: false,
		})
		expect(matchesProgressReporter(borrowed)).toBe(false)
		expect(matchesProgressReporter(Object.create(reporter))).toBe(false)
		expect(matchesProgressReporter(new Proxy(reporter, {}))).toBe(false)
		expect(matchesProgressReporter(revoked)).toBe(false)
		expect(matchesProgressReporter('dot')).toBe(false)
		expect(matchesProgressReporter(['dot', {}])).toBe(false)
		expect(matchesProgressReporter(null)).toBe(false)
		expect(matchesProgressReporter(undefined)).toBe(false)
	})
})

describe('readFileSnapshot', () => {
	it('reads every byte a file holds and an empty file as no bytes', () => {
		const scratch = createScratch({ files: { 'full.txt': 'abc', 'empty.txt': '' } })
		try {
			expect(readFileSnapshot(join(scratch.path, 'full.txt')).toString('utf8')).toBe('abc')
			expect(readFileSnapshot(join(scratch.path, 'empty.txt'))).toHaveLength(0)
		} finally {
			scratch.destroy()
		}
	})

	it('throws the host error for a missing file', () => {
		const scratch = createScratch()
		try {
			expect(readErrorCode(captureError(() => readFileSnapshot(join(scratch.path, 'gone'))))).toBe(
				'ENOENT',
			)
		} finally {
			scratch.destroy()
		}
	})
})

describe('filterProgressEvents', () => {
	it('keeps the lines of one event in order', () => {
		expect(filterProgressEvents(PROGRESS_BAIL_EVENTS, 'cancel').map((event) => event.time)).toEqual(
			[50_000, 50_600],
		)
		expect(filterProgressEvents(PROGRESS_BAIL_EVENTS, 'case').map((event) => event.id)).toEqual([
			'a0',
			'b0',
			'b1',
			'b2',
		])
		expect(filterProgressEvents([], 'end')).toEqual([])
	})
})

describe('extractProgressEvents', () => {
	it('decodes every complete line in file order', () => {
		expect(extractProgressEvents(buildProgressText(PROGRESS_BAIL_EVENTS))).toEqual(
			PROGRESS_BAIL_EVENTS,
		)
	})

	it('skips a partial last line the writer is still appending', () => {
		const complete = buildProgressText(PROGRESS_BAIL_EVENTS.slice(0, 2))
		expect(extractProgressEvents(`${complete}{"event":"ca`)).toEqual(
			PROGRESS_BAIL_EVENTS.slice(0, 2),
		)
		expect(extractProgressEvents('{"event":"init"')).toEqual([])
		expect(extractProgressEvents('')).toEqual([])
	})

	it('decodes lines that end in a carriage return the same way', () => {
		expect(
			extractProgressEvents(buildProgressText(PROGRESS_LIVE_EVENTS).replaceAll('\n', '\r\n')),
		).toEqual(PROGRESS_LIVE_EVENTS)
	})

	it('refuses a complete line that is not a progress event of this format version', () => {
		expect(() => extractProgressEvents('{"event":"init"}\n')).toThrow(
			'Progress record 1 is not a progress event: {"event":"init"}',
		)
		expect(() => extractProgressEvents('{\n')).toThrow('NDJSON line is not valid JSON')
		expect(() =>
			extractProgressEvents(
				buildProgressText([{ event: 'init', version: 1, wall: 1, bail: 0, time: 0, pid: 1 }]),
			),
		).toThrow('Progress record 1 follows format version 1; this reader reads version 2')
	})
})

describe('computeProgressRun', () => {
	it('summarizes a finished bail run', () => {
		const run = computeProgressRun(PROGRESS_BAIL_EVENTS, 0)
		expect(run).toMatchObject({
			pid: 7,
			state: 'interrupted',
			bail: 1,
			elapsed: 54_000,
			done: 4,
			planned: 4,
			exact: true,
			remaining: undefined,
			running: [],
			cancel: { reason: 'test-failure', time: 50_000 },
			overhead: 1.25,
			unhandled: [],
			projects: [
				{
					name: 'unit',
					planned: 4,
					done: 4,
					passed: 0,
					failed: 2,
					skipped: 2,
					pending: 0,
					modules: 2,
					collected: 2,
				},
			],
		})
		// Four results since the first case started at 12.5 s, measured to the end at 54 s.
		expect(run?.rate).toBeCloseTo((4 / 41_500) * 60_000, 6)
	})

	it('counts a case a bail cut off before it started as pending, outside done and the rate', () => {
		const cut = PROGRESS_BAIL_EVENTS.map((event) =>
			event.event === 'case' && event.state === 'skipped'
				? { ...event, state: 'pending' as const }
				: event,
		)
		const run = computeProgressRun(cut, 0)
		expect(run).toMatchObject({
			state: 'interrupted',
			done: 2,
			planned: 4,
			projects: [{ planned: 4, done: 2, passed: 0, failed: 2, skipped: 0, pending: 2 }],
		})
		// Two settled results since the first case started at 12.5 s, measured to the end at 54 s.
		expect(run?.rate).toBeCloseTo((2 / 41_500) * 60_000, 6)
	})

	it('estimates the time left from settled cases only while the run is live', () => {
		const live = [
			...PROGRESS_BAIL_EVENTS.slice(0, 6),
			...PROGRESS_BAIL_EVENTS.slice(7).flatMap((event) =>
				event.event === 'case'
					? [{ ...event, state: event.state === 'skipped' ? ('pending' as const) : event.state }]
					: [],
			),
		]
		const run = computeProgressRun(live, PROGRESS_WALL + 54_000)
		expect(run).toMatchObject({ state: 'live', done: 2, planned: 4, exact: true })
		// Two cases settled at a rate of 2 per 41.5 s leave two planned cases, about 41.5 s.
		expect(run?.remaining).toBeCloseTo(41_500, 6)
	})

	it('marks the causing failure FIRST when its result follows the first cancel', () => {
		expect(computeProgressRun(PROGRESS_BAIL_EVENTS, 0)?.failures).toEqual([
			{
				project: 'unit',
				module: 'fails.test.js',
				name: 'fails first',
				time: 50_500,
				relation: 'first',
				error: { message: 'Error: planted failure', location: 'fails.test.js:1:40' },
			},
			{
				project: 'unit',
				module: 'waits.test.js',
				name: 'runs long',
				time: 53_000,
				relation: 'bail',
				error: { message: 'Error: cut off' },
			},
		])
	})

	it('counts the failures up to the bail setting as causes, whatever the cancel order', () => {
		const init: ProgressInitEvent = {
			event: 'init',
			version: 2,
			wall: PROGRESS_WALL,
			bail: 2,
			time: 0,
			pid: 3,
		}
		const failure: ProgressCaseEvent = {
			event: 'case',
			project: 'unit',
			module: 'a.test.ts',
			id: 'f0',
			name: 'first',
			state: 'failed',
			duration: 10,
			start: PROGRESS_WALL,
			time: 10,
			pid: 3,
		}
		const cancel: ProgressCancelEvent = {
			event: 'cancel',
			reason: 'test-failure',
			wall: PROGRESS_WALL + 20,
			time: 20,
			pid: 3,
		}
		const run = computeProgressRun(
			[
				init,
				failure,
				cancel,
				{ ...failure, id: 'f1', name: 'second' },
				{ ...failure, id: 'f2', name: 'third', time: 30 },
			],
			0,
		)
		expect(run?.failures.map((entry) => entry.relation)).toEqual(['first', 'later', 'bail'])
	})

	it('marks a failure that ended after the cancel as AFTER-BAIL even when its line came first', () => {
		const init: ProgressInitEvent = {
			event: 'init',
			version: 2,
			wall: PROGRESS_WALL,
			bail: 1,
			time: 0,
			pid: 3,
		}
		const failure: ProgressCaseEvent = {
			event: 'case',
			project: 'unit',
			module: 'a.test.ts',
			id: 'f0',
			name: 'first',
			state: 'failed',
			duration: 5,
			start: PROGRESS_WALL,
			time: 10,
			pid: 3,
		}
		const cancel: ProgressCancelEvent = {
			event: 'cancel',
			reason: 'test-failure',
			wall: PROGRESS_WALL + 20,
			time: 20,
			pid: 3,
		}
		const late = computeProgressRun(
			[init, failure, { ...failure, id: 'f1', name: 'second', duration: 25 }, cancel],
			0,
		)
		const early = computeProgressRun(
			[init, failure, { ...failure, id: 'f1', name: 'second', duration: 15 }, cancel],
			0,
		)
		expect(late?.failures.map((entry) => entry.relation)).toEqual(['first', 'bail'])
		expect(early?.failures.map((entry) => entry.relation)).toEqual(['first', 'later'])
	})

	it('reads a live run up to the reading time, with its running cases and no estimate while a module is uncollected', () => {
		const run = computeProgressRun(PROGRESS_LIVE_EVENTS, PROGRESS_WALL + 1_000)
		expect(run).toMatchObject({
			pid: 9,
			state: 'live',
			bail: 0,
			elapsed: 1_000,
			done: 2,
			planned: 4,
			exact: false,
			remaining: undefined,
			running: [{ project: 'light', name: 'closes', duration: 690 }],
			cancel: undefined,
			failures: [],
			overhead: undefined,
			unhandled: [],
		})
		expect(
			run?.projects.map((project) => [project.name, project.modules, project.collected]),
		).toEqual([
			['light', 1, 1],
			['dark', 1, 0],
		])
		// Two results over the 900 ms since the first case started.
		expect(run?.rate).toBeCloseTo((2 / 900) * 60_000, 6)
	})

	it('estimates the time left once every module is collected', () => {
		const run = computeProgressRun(
			PROGRESS_LIVE_EVENTS.map((event) =>
				event.event === 'start'
					? { ...event, specifications: event.specifications.slice(0, 1) }
					: event,
			),
			PROGRESS_WALL + 1_000,
		)
		expect(run?.exact).toBe(true)
		// Two cases left at 2 results per 900 ms.
		expect(run?.remaining).toBeCloseTo(900, 6)
	})

	it('reads a run that has written only its init line', () => {
		expect(computeProgressRun(PROGRESS_LIVE_EVENTS.slice(0, 1), PROGRESS_WALL + 5)).toMatchObject({
			elapsed: 5,
			done: 0,
			planned: 0,
			exact: false,
			rate: undefined,
			remaining: undefined,
			projects: [],
		})
	})

	it('returns undefined for lines no init opens', () => {
		expect(computeProgressRun(PROGRESS_LIVE_EVENTS.slice(1), 0)).toBeUndefined()
		expect(computeProgressRun([], 0)).toBeUndefined()
	})

	it('reads a module that failed to collect as a failure, first when it comes first', () => {
		expect(computeProgressRun(PROGRESS_BROKEN_EVENTS, 0)?.failures).toEqual([
			{
				project: 'unit',
				module: 'broken.test.js',
				name: undefined,
				time: 5_000,
				relation: 'first',
				error: { message: 'Error: broken import', location: 'broken.test.js:1:7' },
			},
			{
				project: 'unit',
				module: 'fine.test.js',
				name: 'adds',
				time: 6_300,
				relation: 'later',
				error: { message: 'Error: later' },
			},
		])
	})

	it('carries the wall time of the init line that opens each run', () => {
		expect(computeProgressRun(PROGRESS_BAIL_EVENTS, 0)?.wall).toBe(PROGRESS_WALL)
	})
	it("counts a module that failed to collect in its project's failed tally", () => {
		const run = computeProgressRun(PROGRESS_BROKEN_EVENTS, 0)
		expect(run?.projects.map((project) => [project.name, project.failed])).toEqual([['unit', 2]])
		expect(run?.failures).toHaveLength(2)
	})

	it('reads the case that caused a bail after a collection failure as a cause when its result follows the cancel', () => {
		const cancel: ProgressCancelEvent = {
			event: 'cancel',
			reason: 'test-failure',
			wall: PROGRESS_WALL + 6_250,
			time: 6_250,
			pid: 5,
		}
		const events = PROGRESS_BROKEN_EVENTS.map((event) =>
			event.event === 'init' ? { ...event, bail: 1 } : event,
		)
		const run = computeProgressRun([...events.slice(0, 5), cancel, ...events.slice(5)], 0)
		expect(run?.failures.map((failure) => [failure.module, failure.relation])).toEqual([
			['broken.test.js', 'first'],
			['fine.test.js', 'later'],
		])
	})

	it("counts module hook errors in its project's failed tally and includes each in failures", () => {
		const init: ProgressInitEvent = {
			event: 'init',
			version: 2,
			wall: PROGRESS_WALL,
			bail: 0,
			time: 0,
			pid: 3,
		}
		const run = computeProgressRun(
			[
				init,
				{
					event: 'start',
					specifications: [{ project: 'unit', module: 'hook.test.ts' }],
					time: 100,
					pid: 3,
				},
				{
					event: 'collected',
					project: 'unit',
					module: 'hook.test.ts',
					planned: 1,
					errors: [],
					time: 200,
					pid: 3,
				},
				{
					event: 'module',
					project: 'unit',
					module: 'hook.test.ts',
					state: 'failed',
					duration: 25,
					errors: [
						{ message: 'Error: module beforeAll boom', location: 'hook.test.ts:2:9' },
						{ message: 'Error: suite beforeAll boom', location: 'hook.test.ts:5:10' },
					],
					time: 300,
					pid: 3,
				},
			],
			0,
		)
		expect(run?.projects.map((project) => [project.name, project.failed])).toEqual([['unit', 2]])
		expect(run?.failures).toEqual([
			{
				project: 'unit',
				module: 'hook.test.ts',
				name: undefined,
				time: 300,
				relation: 'first',
				error: { message: 'Error: module beforeAll boom', location: 'hook.test.ts:2:9' },
			},
			{
				project: 'unit',
				module: 'hook.test.ts',
				name: undefined,
				time: 300,
				relation: 'later',
				error: { message: 'Error: suite beforeAll boom', location: 'hook.test.ts:5:10' },
			},
		])
	})
})

describe('computeProgress', () => {
	it('reads one run per writing process, each from its last init line', () => {
		const second = PROGRESS_BAIL_EVENTS.map((event) => ({ ...event, pid: 8 }))
		const runs = computeProgress(
			[...PROGRESS_LIVE_EVENTS.slice(0, 4), ...second, ...PROGRESS_LIVE_EVENTS],
			PROGRESS_WALL + 1_000,
		)
		expect(runs.map((run) => [run.pid, run.state, run.done])).toEqual([
			[9, 'live', 2],
			[8, 'interrupted', 4],
		])
		expect(computeProgress([], 0)).toEqual([])
	})

	it('groups interleaved lines by the process that wrote them', () => {
		const runs = computeProgress(
			PROGRESS_BAIL_EVENTS.flatMap((event, index) => [
				event,
				...PROGRESS_LIVE_EVENTS.slice(index, index + 1),
			]),
			PROGRESS_WALL + 1_000,
		)
		expect(
			runs.map((run) => [
				run.pid,
				run.state,
				run.elapsed,
				run.done,
				run.planned,
				run.failures.length,
			]),
		).toEqual([
			[7, 'interrupted', 54_000, 4, 4, 2],
			[9, 'live', 1_000, 2, 4, 0],
		])
		expect(runs.at(1)?.running).toEqual([{ project: 'light', name: 'closes', duration: 690 }])
	})

	it('attaches a stage span with no init line to the preceding run, or the last run before any init', () => {
		const build: ProgressSpanEvent = {
			event: 'span',
			category: 'stage',
			label: 'build',
			phase: 'end',
			duration: 400,
			time: 5,
			pid: 99,
		}
		const lint: ProgressSpanEvent = { ...build, label: 'lint', duration: 300, time: 20 }
		const first: ProgressInitEvent = {
			event: 'init',
			version: 2,
			wall: PROGRESS_WALL,
			bail: 0,
			time: 0,
			pid: 1,
		}
		const second: ProgressInitEvent = { ...first, pid: 2 }
		const ends: readonly ProgressEndEvent[] = [
			{ event: 'end', reason: 'passed', overhead: 0, unhandled: [], time: 1_000, pid: 1 },
			{ event: 'end', reason: 'passed', overhead: 0, unhandled: [], time: 2_000, pid: 2 },
		]
		const owned = [first, second, ...ends]
		const runs = computeProgress([build, first, lint, second, ...ends], 0)
		expect(runs.map((run) => [run.pid, run.elapsed, run.spans])).toEqual([
			[
				1,
				1_000,
				[{ scope: 'stage', project: undefined, module: undefined, name: 'lint', duration: 300 }],
			],
			[
				2,
				2_000,
				[{ scope: 'stage', project: undefined, module: undefined, name: 'build', duration: 400 }],
			],
		])
		expect(runs.map((run) => ({ ...run, spans: [] }))).toEqual(computeProgress(owned, 0))
		expect(build.pid).toBe(99)
	})

	it('returns no run from stage spans when no init line exists', () => {
		const orphan: ProgressSpanEvent = {
			event: 'span',
			category: 'stage',
			label: 'build',
			phase: 'end',
			duration: 400,
			time: 5,
			pid: 99,
		}
		expect(computeProgress([orphan], 0)).toEqual([])
	})
})

describe('computeProgressSpans', () => {
	it('derives every scope from finished lines, slowest first, with coarse scopes first on ties', () => {
		const stamp = { time: 1, pid: 1 }
		const spans = computeProgressSpans([
			{ event: 'init', version: 2, wall: PROGRESS_WALL, bail: 0, ...stamp },
			{
				event: 'span',
				category: 'stage',
				label: 'typecheck',
				phase: 'end',
				duration: 900,
				detail: 'src',
				...stamp,
			},
			{
				event: 'span',
				category: 'stage',
				label: 'typecheck',
				phase: 'start',
				duration: 5,
				...stamp,
			},
			{
				event: 'module',
				project: 'unit',
				module: 'a.test.ts',
				state: 'passed',
				duration: 300,
				...stamp,
			},
			{
				event: 'module',
				project: 'unit',
				module: 'b.test.ts',
				state: 'passed',
				duration: 200,
				...stamp,
			},
			{
				event: 'module',
				project: 'dom',
				module: 'c.test.ts',
				state: 'passed',
				duration: 100,
				...stamp,
			},
			{
				event: 'module',
				project: 'dom',
				module: 'd.test.ts',
				state: 'failed',
				duration: -1,
				...stamp,
			},
			{
				event: 'module',
				project: 'dom',
				module: 'e.test.ts',
				state: 'failed',
				duration: Number.NaN,
				...stamp,
			},
			{
				event: 'span',
				category: 'harness',
				label: 'beforeAll',
				phase: 'end',
				duration: 150,
				detail: 'a.test.ts',
				project: 'unit',
				module: 'a.test.ts',
				...stamp,
			},
			{
				event: 'span',
				category: 'harness',
				label: 'afterAll',
				phase: 'end',
				duration: 60,
				detail: 'saves forms',
				project: 'unit',
				module: 'a.test.ts',
				...stamp,
			},
			{
				event: 'span',
				category: 'harness',
				label: 'beforeAll',
				phase: 'start',
				duration: 0,
				project: 'unit',
				module: 'a.test.ts',
				...stamp,
			},
			{
				event: 'case',
				project: 'unit',
				module: 'a.test.ts',
				id: 'a0',
				name: 'adds',
				state: 'passed',
				duration: 120,
				...stamp,
			},
			{
				event: 'case',
				project: 'unit',
				module: 'a.test.ts',
				id: 'a1',
				name: 'skips',
				state: 'skipped',
				...stamp,
			},
			{
				event: 'case',
				project: 'unit',
				module: 'a.test.ts',
				id: 'a2',
				name: 'hangs',
				state: 'failed',
				duration: Number.POSITIVE_INFINITY,
				...stamp,
			},
			{
				event: 'case',
				project: 'unit',
				module: 'b.test.ts',
				id: 'b0',
				name: 'alpha',
				state: 'passed',
				duration: 10,
				...stamp,
			},
			{
				event: 'case',
				project: 'unit',
				module: 'b.test.ts',
				id: 'b1',
				name: 'Zeta',
				state: 'passed',
				duration: 10,
				...stamp,
			},
			{
				event: 'span',
				category: 'journey',
				label: 'click',
				phase: 'checkout',
				step: 'click Save',
				duration: 60,
				project: 'unit',
				module: 'a.test.ts',
				...stamp,
			},
			{
				event: 'span',
				category: 'journey',
				label: 'type',
				duration: 40,
				project: 'unit',
				module: 'a.test.ts',
				...stamp,
			},
			{ event: 'span', category: 'journey', label: 'start', ...stamp },
			{ event: 'span', category: 'annotation', label: 'note', duration: 500, ...stamp },
		])
		expect(
			spans.map((span) => [span.scope, span.project, span.module, span.name, span.duration]),
		).toEqual([
			['stage', undefined, undefined, 'typecheck (src)', 900],
			['project', 'unit', undefined, 'unit', 500],
			['module', 'unit', 'a.test.ts', 'a.test.ts', 300],
			['module', 'unit', 'b.test.ts', 'b.test.ts', 200],
			['hook', 'unit', 'a.test.ts', 'beforeAll', 150],
			['case', 'unit', 'a.test.ts', 'adds', 120],
			['project', 'dom', undefined, 'dom', 100],
			['module', 'dom', 'c.test.ts', 'c.test.ts', 100],
			['hook', 'unit', 'a.test.ts', 'afterAll: saves forms', 60],
			['step', 'unit', 'a.test.ts', 'checkout: click Save', 60],
			['step', 'unit', 'a.test.ts', 'type', 40],
			['case', 'unit', 'b.test.ts', 'Zeta', 10],
			['case', 'unit', 'b.test.ts', 'alpha', 10],
		])
	})

	it('returns no span from lines that carry no finished duration', () => {
		expect(computeProgressSpans([])).toEqual([])
		expect(
			computeProgressSpans(PROGRESS_LIVE_EVENTS.filter((event) => event.event !== 'case')),
		).toEqual([])
	})

	it('keeps journey steps recorded inside a phase named start', () => {
		const spans = computeProgressSpans([
			{
				event: 'span',
				category: 'journey',
				label: 'click',
				phase: 'start',
				step: 'click Save',
				duration: 25,
				project: 'dom',
				module: 'a.test.ts',
				time: 5,
				pid: 1,
			},
		])
		expect(spans).toEqual([
			{
				scope: 'step',
				project: 'dom',
				module: 'a.test.ts',
				name: 'start: click Save',
				duration: 25,
			},
		])
	})
})

describe('compareProgressSpans', () => {
	it('orders by scope, then project, module, and name by code unit', () => {
		const base: ProgressSpan = {
			scope: 'case',
			project: 'unit',
			module: 'a.test.ts',
			name: 'adds',
			duration: 1,
		}
		const zeta: ProgressSpan = { ...base, name: 'Zeta' }
		expect(compareProgressSpans(base, { ...base, scope: 'module' })).toBeGreaterThan(0)
		expect(compareProgressSpans(base, { ...base, project: undefined })).toBeGreaterThan(0)
		expect(compareProgressSpans(base, { ...base, module: 'b.test.ts' })).toBeLessThan(0)
		expect(compareProgressSpans(zeta, { ...base, name: 'alpha' })).toBeLessThan(0)
		expect(compareProgressSpans(base, { ...base, duration: 99 })).toBe(0)
	})
})

describe('computeProgressDrift', () => {
	it('sums each identity per side and sorts by delta, added, then removed', () => {
		const located = { project: 'unit', module: 'a.test.ts' }
		const drift = computeProgressDrift(
			[
				{ scope: 'case', ...located, name: 'adds', duration: 20 },
				{ scope: 'case', ...located, name: 'adds', duration: 30 },
				{ scope: 'module', ...located, name: 'a.test.ts', duration: 100 },
				{ scope: 'step', ...located, name: 'gone', duration: 15 },
				{ scope: 'case', ...located, name: 'zero', duration: 0 },
			],
			[
				{ scope: 'case', ...located, name: 'adds', duration: 80 },
				{ scope: 'module', ...located, name: 'a.test.ts', duration: 90 },
				{ scope: 'case', ...located, name: 'fresh', duration: 70 },
				{ scope: 'module', project: 'unit', module: 'b.test.ts', name: 'b.test.ts', duration: 30 },
				{ scope: 'case', ...located, name: 'zero', duration: 5 },
			],
		)
		expect(
			drift.map((entry) => [
				entry.scope,
				entry.name,
				entry.before,
				entry.after,
				entry.delta,
				entry.ratio,
			]),
		).toEqual([
			['case', 'fresh', undefined, 70, undefined, undefined],
			['module', 'b.test.ts', undefined, 30, undefined, undefined],
			['case', 'adds', 50, 80, 30, 1.6],
			['case', 'zero', 0, 5, 5, undefined],
			['module', 'a.test.ts', 100, 90, -10, 0.9],
			['step', 'gone', 15, undefined, undefined, undefined],
		])
		expect(drift.at(0)).toEqual({
			scope: 'case',
			project: 'unit',
			module: 'a.test.ts',
			name: 'fresh',
			before: undefined,
			after: 70,
			delta: undefined,
			ratio: undefined,
		})
	})

	it('returns no entry for two empty lists', () => {
		expect(computeProgressDrift([], [])).toEqual([])
	})
})

describe('readProgress', () => {
	it('reads a file once, leaving out a partial last line cut inside a character', () => {
		const scratch = createScratch()
		try {
			const path = join(scratch.path, 'progress.jsonl')
			const partial = Buffer.from('{"event":"ready","name":"é', 'utf8')
			writeFileSync(
				path,
				Buffer.concat([
					Buffer.from(buildProgressText(PROGRESS_BAIL_EVENTS), 'utf8'),
					partial.subarray(0, partial.length - 1),
				]),
			)
			expect(readProgress(path, 0)).toEqual(computeProgress(PROGRESS_BAIL_EVENTS, 0))
		} finally {
			scratch.destroy()
		}
	})

	it('measures a live run to the reading time it is given', () => {
		const scratch = createScratch({
			files: { 'live.jsonl': buildProgressText(PROGRESS_LIVE_EVENTS) },
		})
		try {
			const [run] = readProgress(join(scratch.path, 'live.jsonl'), PROGRESS_WALL + 2_000)
			expect(run?.elapsed).toBe(2_000)
		} finally {
			scratch.destroy()
		}
	})
})

describe('renderDuration', () => {
	it('renders whole minutes and two-digit seconds', () => {
		expect(renderDuration(0)).toBe('0m00s')
		expect(renderDuration(59_999)).toBe('0m59s')
		expect(renderDuration(65_400)).toBe('1m05s')
		expect(renderDuration(3_600_000)).toBe('60m00s')
	})

	it('renders a negative or non-finite duration as zero', () => {
		expect(renderDuration(-5)).toBe('0m00s')
		expect(renderDuration(-0)).toBe('0m00s')
		expect(renderDuration(Number.NaN)).toBe('0m00s')
		expect(renderDuration(Number.POSITIVE_INFINITY)).toBe('0m00s')
	})
})

describe('renderProgress', () => {
	it('renders a finished bail run with its cancel and labelled failures', () => {
		expect(renderProgress(computeProgress(PROGRESS_BAIL_EVENTS, 0))).toBe(
			[
				'run 7 interrupted bail=1: 4/4 cases, elapsed 0m54s, rate 5.8/min, ETA -',
				'  unit  4/4  passed 0 failed 2 skipped 2',
				'  cancelled (test-failure) at 0m50s',
				'  FIRST 0m50s  [unit] fails.test.js > fails first',
				'    Error: planted failure',
				'    at fails.test.js:1:40',
				'  AFTER-BAIL 0m53s  [unit] waits.test.js > runs long',
				'    Error: cut off',
				'  reporter overhead 1.25 ms',
			].join('\n'),
		)
	})

	it('renders the cases a bail cut off before they started as pending, outside done', () => {
		const cut = PROGRESS_BAIL_EVENTS.map((event) =>
			event.event === 'case' && event.state === 'skipped'
				? { ...event, state: 'pending' as const }
				: event,
		)
		expect(renderProgress(computeProgress(cut, 0)).split('\n').slice(0, 2)).toEqual([
			'run 7 interrupted bail=1: 2/4 cases, elapsed 0m54s, rate 2.9/min, ETA -',
			'  unit  2/4  passed 0 failed 2 skipped 0 pending 2',
		])
	})

	it('renders a live run with its open total, uncollected module, and running case', () => {
		expect(renderProgress(computeProgress(PROGRESS_LIVE_EVENTS, PROGRESS_WALL + 1_000))).toBe(
			[
				'run 9 live full: 2/4+ cases, elapsed 0m01s, rate 133.3/min, ETA -',
				'  light  2/4  passed 2 failed 0 skipped 0',
				'  dark   0/0  passed 0 failed 0 skipped 0  (0/1 modules collected)',
				'  running 0m00s  [light] closes',
			].join('\n'),
		)
	})

	it('renders a module that failed to collect by its path', () => {
		expect(renderProgress(computeProgress(PROGRESS_BROKEN_EVENTS, 0))).toBe(
			[
				'run 5 failed full: 1/1 cases, elapsed 0m07s, rate 75.0/min, ETA -',
				'  unit  1/1  passed 0 failed 2 skipped 0',
				'  FIRST 0m05s  [unit] broken.test.js',
				'    Error: broken import',
				'    at broken.test.js:1:7',
				'  FAILED 0m06s  [unit] fine.test.js > adds',
				'    Error: later',
				'  reporter overhead 0.75 ms',
			].join('\n'),
		)
	})

	it('renders a failure that carried no error', () => {
		const silent: ProgressCaseEvent = {
			event: 'case',
			project: 'unit',
			module: 'a.test.ts',
			id: 's0',
			name: 'fails quietly',
			state: 'failed',
			time: 2_000,
			pid: 9,
		}
		expect(
			renderProgress(computeProgress([...PROGRESS_LIVE_EVENTS.slice(0, 1), silent], 0)).split('\n'),
		).toEqual(
			expect.arrayContaining([
				'  FIRST 0m02s  [unit] a.test.ts > fails quietly',
				'    (no error recorded)',
			]),
		)
	})

	it('renders an unhandled error and nothing for no runs', () => {
		const end: ProgressEndEvent = {
			event: 'end',
			reason: 'failed',
			overhead: 0.5,
			unhandled: [{ message: 'Error: leaked' }],
			time: 70_000,
			pid: 9,
		}
		const ended = [...PROGRESS_LIVE_EVENTS.slice(0, 1), end]
		expect(renderProgress(computeProgress(ended, 0))).toBe(
			[
				'run 9 failed full: 0/0+ cases, elapsed 1m10s, rate -, ETA -',
				'  UNHANDLED',
				'    Error: leaked',
				'  reporter overhead 0.5 ms',
			].join('\n'),
		)
		expect(renderProgress([])).toBe('')
	})
})

describe('filterProgressScopes', () => {
	it('keeps the entries whose scope the options list, in order, and every entry without a list', () => {
		const spans: readonly ProgressSpan[] = [
			{ scope: 'module', project: 'unit', module: 'a.test.ts', name: 'a.test.ts', duration: 5 },
			{ scope: 'case', project: 'unit', module: 'a.test.ts', name: 'adds', duration: 4 },
			{ scope: 'step', project: 'unit', module: 'a.test.ts', name: 'click Save', duration: 3 },
		]
		expect(
			filterProgressScopes(spans, { scopes: ['step', 'module'] }).map((span) => span.name),
		).toEqual(['a.test.ts', 'click Save'])
		expect(filterProgressScopes(spans)).toEqual(spans)
		expect(filterProgressScopes(spans, { scopes: [] })).toEqual([])
	})
})

describe('resolveProgressLimit', () => {
	it('returns the default for an absent or non-finite limit and a whole non-negative limit otherwise', () => {
		expect(resolveProgressLimit()).toBe(PROGRESS_SPAN_LIMIT)
		expect(resolveProgressLimit({ limit: Number.NaN })).toBe(PROGRESS_SPAN_LIMIT)
		expect(resolveProgressLimit({ limit: Number.POSITIVE_INFINITY })).toBe(PROGRESS_SPAN_LIMIT)
		expect(resolveProgressLimit({ limit: 2.7 })).toBe(2)
		expect(resolveProgressLimit({ limit: 0 })).toBe(0)
		expect(resolveProgressLimit({ limit: -3 })).toBe(0)
	})
})

describe('renderProgressIdentity', () => {
	it('renders the project tag, the module, and the name with secrets redacted', () => {
		expect(
			renderProgressIdentity({
				scope: 'case',
				project: 'token=hunter2',
				module: 'Bearer abc.def',
				name: 'sends\npassword=hunter2',
				duration: 1,
			}),
		).toBe('[token=[REDACTED]] Bearer [REDACTED] :: sends password=[REDACTED]')
		expect(
			renderProgressIdentity({
				scope: 'module',
				project: 'unit',
				module: 'a.test.ts',
				name: 'a.test.ts',
				duration: 1,
			}),
		).toBe('[unit] a.test.ts')
		expect(
			renderProgressIdentity({
				scope: 'stage',
				project: undefined,
				module: undefined,
				name: 'build',
				duration: 1,
			}),
		).toBe('build')
	})
})

describe('renderProgressSpans', () => {
	it('renders each run with its shares, scope filter, and limit', () => {
		const run: ProgressRun = {
			...requireValue(computeProgressRun(PROGRESS_BAIL_EVENTS, 0)),
			spans: [
				{
					scope: 'module',
					project: 'unit',
					module: 'a.test.ts',
					name: 'a.test.ts',
					duration: 27_000,
				},
				{
					scope: 'case',
					project: 'unit',
					module: 'a.test.ts',
					name: 'sends token=hunter2',
					duration: 5_400,
				},
				{
					scope: 'stage',
					project: undefined,
					module: undefined,
					name: 'build\nall',
					duration: 540,
				},
			],
		}
		expect(renderProgressSpans([run])).toBe(
			[
				'run 7 interrupted elapsed=54000ms spans=3/3',
				'  module 27000ms (50.0%) [unit] a.test.ts',
				'  case 5400ms (10.0%) [unit] a.test.ts :: sends token=[REDACTED]',
				'  stage 540ms (1.0%) build all',
			].join('\n'),
		)
		expect(renderProgressSpans([run], { scopes: ['case', 'stage'], limit: 1 })).toBe(
			[
				'run 7 interrupted elapsed=54000ms spans=1/2',
				'  case 5400ms (10.0%) [unit] a.test.ts :: sends token=[REDACTED]',
			].join('\n'),
		)
		expect(renderProgressSpans([run], { limit: Number.NaN }).split('\n')).toHaveLength(4)
		expect(renderProgressSpans([run], { limit: 1.9 }).split('\n')).toHaveLength(2)
		expect(renderProgressSpans([{ ...run, elapsed: 0 }], { scopes: ['stage'] })).toBe(
			['run 7 interrupted elapsed=0ms spans=1/1', '  stage 540ms (-) build all'].join('\n'),
		)
	})

	it('renders an empty state for a zero limit, an unmatched scope, and a run with no spans', () => {
		const run: ProgressRun = {
			...requireValue(computeProgressRun(PROGRESS_BAIL_EVENTS, 0)),
			spans: [{ scope: 'case', project: 'unit', module: 'a.test.ts', name: 'adds', duration: 5 }],
		}
		expect(renderProgressSpans([run], { limit: 0 })).toBe(
			['run 7 interrupted elapsed=54000ms spans=0/1', '  (no spans)'].join('\n'),
		)
		expect(renderProgressSpans([run, { ...run, pid: 8, spans: [] }], { limit: -2 })).toBe(
			[
				'run 7 interrupted elapsed=54000ms spans=0/1',
				'  (no spans)',
				'run 8 interrupted elapsed=54000ms spans=0/0',
				'  (no spans)',
			].join('\n'),
		)
		expect(renderProgressSpans([run], { scopes: ['hook'] })).toBe(
			['run 7 interrupted elapsed=54000ms spans=0/0', '  (no spans)'].join('\n'),
		)
		expect(renderProgressSpans([])).toBe('')
	})
})

describe('renderProgressDrift', () => {
	it('renders both sides, the signed delta, and the ratio, with a dash for each absent value', () => {
		const entries: readonly ProgressDrift[] = [
			{
				scope: 'case',
				project: 'unit',
				module: 'a.test.ts',
				name: 'fresh',
				before: undefined,
				after: 70,
				delta: undefined,
				ratio: undefined,
			},
			{
				scope: 'case',
				project: 'unit',
				module: 'a.test.ts',
				name: 'adds',
				before: 50,
				after: 80,
				delta: 30,
				ratio: 1.6,
			},
			{
				scope: 'case',
				project: 'unit',
				module: 'a.test.ts',
				name: 'zero',
				before: 0,
				after: 0,
				delta: 0,
				ratio: undefined,
			},
			{
				scope: 'module',
				project: 'unit',
				module: 'a.test.ts',
				name: 'a.test.ts',
				before: 100,
				after: 90,
				delta: -10,
				ratio: 0.9,
			},
			{
				scope: 'step',
				project: undefined,
				module: undefined,
				name: 'Bearer abc.def',
				before: 15,
				after: undefined,
				delta: undefined,
				ratio: undefined,
			},
		]
		expect(renderProgressDrift(entries)).toBe(
			[
				'drift 5/5',
				'  case - -> 70ms (-, -) [unit] a.test.ts :: fresh',
				'  case 50ms -> 80ms (+30ms, 1.60x) [unit] a.test.ts :: adds',
				'  case 0ms -> 0ms (+0ms, -) [unit] a.test.ts :: zero',
				'  module 100ms -> 90ms (-10ms, 0.90x) [unit] a.test.ts',
				'  step 15ms -> - (-, -) Bearer [REDACTED]',
			].join('\n'),
		)
		expect(renderProgressDrift(entries, { scopes: ['case'], limit: 1 })).toBe(
			['drift 1/3', '  case - -> 70ms (-, -) [unit] a.test.ts :: fresh'].join('\n'),
		)
		expect(renderProgressDrift(entries, { limit: 0 })).toBe(
			['drift 0/5', '  (no spans)'].join('\n'),
		)
		expect(renderProgressDrift([])).toBe(['drift 0/0', '  (no spans)'].join('\n'))
	})
})

describe('executeNodeScript', () => {
	it('runs a Node script with options and captures stdout, stderr, and status', () => {
		const scratch = createScratch({
			files: {
				'echo.mjs': [
					"import { readFileSync } from 'node:fs'",
					"const stdin = readFileSync(0, 'utf8')",
					'console.log(JSON.stringify({ args: process.argv.slice(2), env: process.env.PROBE_FLAG, stdin }))',
					"console.error('warn-line')",
					'process.exit(3)',
				].join('\n'),
			},
		})
		try {
			const result = executeNodeScript('echo.mjs', {
				directory: scratch.path,
				arguments: ['one', 'two'],
				environment: { ...process.env, PROBE_FLAG: 'enabled' },
				input: 'payload',
			})
			expect(result.status).toBe(3)
			expect(result.signal).toBeUndefined()
			expect(JSON.parse(result.stdout.trim())).toStrictEqual({
				args: ['one', 'two'],
				env: 'enabled',
				stdin: 'payload',
			})
			expect(result.stderr.trim()).toBe('warn-line')
			expect(result.output).toBe(`${result.stdout}${result.stderr}`)
			expect(Object.isFrozen(result)).toBe(true)
			expect(() => executeNodeScript('echo.mjs', { directory: scratch.path, timeout: -1 })).toThrow(
				'Script budget must be finite and non-negative',
			)
		} finally {
			scratch.destroy()
		}
	})

	it('reports spawn errors and signal termination on timeout', () => {
		const scratch = createScratch({
			files: {
				'spin.mjs': 'setInterval(() => {}, 1000)',
			},
		})
		try {
			expect(() =>
				executeNodeScript('spin.mjs', { directory: scratch.path, timeout: 100 }),
			).toThrow(/ETIMEDOUT/u)
		} finally {
			scratch.destroy()
		}
	})
})

describe('executeNodeProbe', () => {
	it('writes a contained probe script, runs it cleanly, and refuses escapes or failures', () => {
		const scratch = createScratch()
		try {
			expect(
				executeNodeProbe(scratch.path, 'nested/ok.mjs', "console.log('  hello probe  ')"),
			).toBe('hello probe')
			expect(() => executeNodeProbe(scratch.path, '../escape.mjs', "console.log('nope')")).toThrow(
				'Path outside scratch directory: ../escape.mjs',
			)
			expect(() =>
				executeNodeProbe(
					scratch.path,
					'nested/fail.mjs',
					"console.error('bad state'); process.exit(2)",
				),
			).toThrow("Node probe 'nested/fail.mjs' exited with 2: bad state")
		} finally {
			scratch.destroy()
		}
	})
})

describe('terminatePid', () => {
	it('ignores invalid pids and terminates a live child process', async () => {
		terminatePid(undefined)
		terminatePid(0)
		terminatePid(-1)
		terminatePid(1.5)

		const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
		try {
			const exited = once(child, 'exit')
			terminatePid(child.pid)
			await exited
			expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
		} finally {
			await terminateChild(child)
		}
	})
})

describe('terminateChild', () => {
	it('settles immediately for an exited handle, kills a live child, and cleans up timeout listeners', async () => {
		const exitedHandle = new TestChildHandle(0)
		await terminateChild(exitedHandle)
		expect(exitedHandle.killed).toBe(0)

		const stalledHandle = new TestChildHandle()
		await expect(terminateChild(stalledHandle, 20)).rejects.toThrow(
			'Child process did not exit within 20ms',
		)
		expect(stalledHandle.killed).toBe(1)
		expect(stalledHandle.exitListeners).toBe(0)

		await expect(terminateChild(exitedHandle, -1)).rejects.toThrow(
			'Terminate budget must be finite and non-negative',
		)

		const live = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
		await terminateChild(live)
		expect(live.exitCode !== null || live.signalCode !== null).toBe(true)
	})
})

describe('resolveProgressPaths', () => {
	it('returns an empty tuple when options, outputFile, and environment omit progress destinations', () => {
		const root = resolve('root-fixture')
		expect(resolveProgressPaths(root, undefined, { environment: {} })).toEqual([])
		expect(resolveProgressPaths(root, 'report.txt', { environment: {} })).toEqual([])
		expect(
			resolveProgressPaths(
				root,
				{ json: 'report.json', progress: '' },
				{ file: '', environment: { ORKESTREL_PROGRESS_FILE: '' } },
			),
		).toEqual([])
	})

	it('prefers options.file ahead of outputFile.progress and ignores empty primary strings', () => {
		const root = resolve('root-fixture')
		expect(
			resolveProgressPaths(
				root,
				{ progress: 'vitest.jsonl' },
				{ file: 'explicit.jsonl', environment: {} },
			),
		).toEqual([resolve(root, 'explicit.jsonl')])
		expect(
			resolveProgressPaths(root, { progress: 'vitest.jsonl' }, { file: '', environment: {} }),
		).toEqual([resolve(root, 'vitest.jsonl')])
	})

	it('appends ORKESTREL_PROGRESS_FILE after a distinct primary destination in order', () => {
		const root = resolve('root-fixture')
		expect(
			resolveProgressPaths(
				root,
				{ progress: 'ignored.jsonl' },
				{ file: 'primary.jsonl', environment: { ORKESTREL_PROGRESS_FILE: 'tee.jsonl' } },
			),
		).toEqual([resolve(root, 'primary.jsonl'), resolve(root, 'tee.jsonl')])
		expect(
			resolveProgressPaths(
				root,
				{ progress: 'vitest.jsonl' },
				{ file: '', environment: { ORKESTREL_PROGRESS_FILE: 'tee.jsonl' } },
			),
		).toEqual([resolve(root, 'vitest.jsonl'), resolve(root, 'tee.jsonl')])
		expect(
			resolveProgressPaths(root, undefined, {
				environment: { ORKESTREL_PROGRESS_FILE: 'tee.jsonl' },
			}),
		).toEqual([resolve(root, 'tee.jsonl')])
	})

	it('reads exact own-key ORKESTREL_PROGRESS_FILE ahead of lowercase keys and stops on empty own key', () => {
		const root = resolve('root-fixture')
		expect(
			resolveProgressPaths(root, undefined, {
				environment: {
					orkestrel_progress_file: 'lower.jsonl',
					ORKESTREL_PROGRESS_FILE: 'upper.jsonl',
				},
			}),
		).toEqual([resolve(root, 'upper.jsonl')])
		expect(
			resolveProgressPaths(root, undefined, {
				environment: {
					orkestrel_progress_file: 'lower.jsonl',
					ORKESTREL_PROGRESS_FILE: '',
				},
			}),
		).toEqual([])
		expect(
			resolveProgressPaths(root, undefined, {
				environment: {
					orkestrel_progress_file: 'lower.jsonl',
					ORKESTREL_PROGRESS_FILE: undefined,
				},
			}),
		).toEqual([])
		expect(
			resolveProgressPaths(root, undefined, {
				environment: { orkestrel_progress_file: 'lower.jsonl' },
			}),
		).toEqual([resolve(root, 'lower.jsonl')])
		expect(
			resolveProgressPaths(root, undefined, {
				environment: {
					orkestrel_progress_file: '',
					OrKeStReL_pRoGrEsS_fIlE: 'later.jsonl',
				},
			}),
		).toEqual([])
	})

	it('deduplicates identical paths, parent traversals, missing paths, and hard links in order', () => {
		const scratch = createScratch({ prefix: 'progress-paths-' })
		try {
			mkdirSync(join(scratch.path, 'sub'))
			expect(
				resolveProgressPaths(
					scratch.path,
					{ progress: 'sub/missing.jsonl' },
					{ environment: { ORKESTREL_PROGRESS_FILE: './sub/../sub/missing.jsonl' } },
				),
			).toEqual([resolve(scratch.path, 'sub', 'missing.jsonl')])
			expect(
				resolveProgressPaths(
					scratch.path,
					{ progress: 'sub/a.jsonl' },
					{ environment: { ORKESTREL_PROGRESS_FILE: 'sub/b.jsonl' } },
				),
			).toEqual([resolve(scratch.path, 'sub', 'a.jsonl'), resolve(scratch.path, 'sub', 'b.jsonl')])
			scratch.write('primary.jsonl', '')
			linkSync(join(scratch.path, 'primary.jsonl'), join(scratch.path, 'alias.jsonl'))
			expect(
				resolveProgressPaths(
					scratch.path,
					{ progress: 'alias.jsonl' },
					{ file: 'primary.jsonl', environment: { ORKESTREL_PROGRESS_FILE: 'alias.jsonl' } },
				),
			).toEqual([resolve(scratch.path, 'primary.jsonl')])
		} finally {
			scratch.destroy()
		}
	})

	it.runIf(process.platform === 'win32')(
		'deduplicates Windows extended prefixes and case variants even on a missing drive',
		() => {
			expect(
				resolveProgressPaths(
					'C:\\dir',
					{ progress: '\\\\?\\C:\\DIR\\progress.jsonl' },
					{ environment: { ORKESTREL_PROGRESS_FILE: 'c:\\dir\\Progress.jsonl' } },
				),
			).toEqual(['\\\\?\\C:\\DIR\\progress.jsonl'])
			expect(
				resolveProgressPaths(
					'Q:\\missing-root',
					{ progress: 'Q:\\Missing-Root\\Sub\\a.jsonl' },
					{ environment: { ORKESTREL_PROGRESS_FILE: 'q:\\missing-root\\sub\\A.JSONL' } },
				),
			).toEqual(['Q:\\Missing-Root\\Sub\\a.jsonl'])
		},
	)
})

describe('resolveProgressMode', () => {
	it('selects tty only when auto resolves over an interactive non-CI non-dumb terminal', () => {
		const { stream: tty } = createProgressStream({ isTTY: true })
		const { stream: pipe } = createProgressStream({ isTTY: false })
		expect(resolveProgressMode('auto', tty, {})).toBe('tty')
		expect(resolveProgressMode(undefined, tty, {})).toBe('tty')
		expect(resolveProgressMode('auto', tty, { CI: 'true' })).toBe('line')
		expect(resolveProgressMode('auto', tty, { TERM: 'dumb' })).toBe('line')
		expect(resolveProgressMode('auto', pipe, {})).toBe('line')
		expect(resolveProgressMode('tty', pipe, { CI: 'true' })).toBe('tty')
		expect(resolveProgressMode('line', tty, {})).toBe('line')
		expect(resolveProgressMode('silent', tty, {})).toBe('silent')
	})
})

describe('redactProgressText', () => {
	it('strips control codes and redacts bearer tokens, URL credentials, and secret assignments', () => {
		expect(redactProgressText('\u001b[31mred\u001b[0m\u0007')).toBe('red')
		expect(redactProgressText('fake\rspoof\nsecond')).toBe('fake spoof\nsecond')
		expect(redactProgressText('a\r\nb')).toBe('a\nb')
		expect(redactProgressText('Authorization: Bearer secret-value-123')).toBe(
			'Authorization: Bearer [REDACTED]',
		)
		expect(redactProgressText('https://alice:hunter2@example.com/path')).toBe(
			'https://[REDACTED]:[REDACTED]@example.com/path',
		)
		expect(redactProgressText('apiKey=my-secret-value token=abc123')).toBe(
			'apiKey=[REDACTED] token=[REDACTED]',
		)
		expect(redactProgressText('leaked ghp_1234567890abcdef token')).toBe('leaked [REDACTED] token')
	})
})

describe('filterProgressConsole', () => {
	it('drops trace frames while keeping mixed user lines and passing ordinary logs through', () => {
		expect(
			filterProgressConsole(
				'\u0000orkestrel:trace:{"category":"journey","label":"start","time":0}\n',
			),
		).toBeUndefined()
		expect(
			filterProgressConsole(
				'before\n\u0000orkestrel:trace:{"category":"journey","label":"click","time":5}\nafter',
			),
		).toBe('before\nafter')
		expect(filterProgressConsole('plain user output\n')).toBe('plain user output\n')
	})
})

describe('wrapProgressConsole', () => {
	it('suppresses trace-only payloads and forwards stripped non-trace content to previous handlers', () => {
		const seen: string[] = []
		const wrapped = wrapProgressConsole((log) => {
			seen.push(log)
			return !log.includes('muted')
		})
		expect(
			wrapped(
				'\u0000orkestrel:trace:{"category":"journey","label":"start","time":0}',
				'stdout',
				undefined,
			),
		).toBe(false)
		expect(seen).toStrictEqual([])
		expect(
			wrapped(
				'kept\n\u0000orkestrel:trace:{"category":"journey","label":"click","time":5}\nmuted',
				'stdout',
				undefined,
			),
		).toBe(false)
		expect(seen).toStrictEqual(['kept\nmuted'])
	})
})

describe('installProgressConsole', () => {
	it('installs the branded trace filter at most once on a Vitest config object', () => {
		const config: { onConsoleLog?: ProgressConsoleFilter } = Object.assign(
			{},
			{ onConsoleLog: (log: string) => log !== 'drop-me' },
		)
		installProgressConsole(config)
		const first = config.onConsoleLog
		installProgressConsole(config)
		expect(config.onConsoleLog).toBe(first)
		expect(
			first?.(
				'\u0000orkestrel:trace:{"category":"journey","label":"start","time":0}',
				'stdout',
				undefined,
			),
		).toBe(false)
		expect(first?.('drop-me', 'stdout', undefined)).toBe(false)
		expect(first?.('keep-me', 'stdout', undefined)).toBe(true)
	})
})

describe('renderProgressFailure', () => {
	it('formats failure relation, redacted error, location, journey steps, and console lines', () => {
		const rendered = renderProgressFailure(
			{
				project: 'browser\rspoof\nproj',
				module: 'app\r.test.ts',
				name: 'submits\r\nform',
				time: 5_000,
				relation: 'first',
				error: {
					message: 'Error: Bearer secret-token\rspoof\nline2',
					location: 'app.test.ts:12:4\rspoof',
					cause: 'Error: inner cause\rspoof',
					diff: '- Expected\n+ Received: Bearer hidden-secret\rspoof',
				},
			},
			{
				steps: ['[auth] click Save -> pending\rspoof'],
				console: ['token=my-secret\rspoof'],
				styled: false,
			},
		)
		expect(rendered).not.toContain('\r')
		expect(rendered).not.toContain('hidden-secret')
		expect(rendered).toContain('  FIRST 0m05s  [browser spoof proj] app .test.ts > submits form')
		expect(rendered).toContain('    Error: Bearer [REDACTED] spoof line2')
		expect(rendered).toContain('    at app.test.ts:12:4 spoof')
		expect(rendered).toContain('    caused by: Error: inner cause spoof')
		expect(rendered).toContain('    - Expected')
		expect(rendered).toContain('    + Received: Bearer [REDACTED] spoof')
		expect(rendered).toContain('      [auth] click Save -> pending spoof')
		expect(rendered).toContain('      token=[REDACTED] spoof')
		expect(rendered).not.toContain('\u001b[')
	})
})

describe('renderProgressPulse', () => {
	it('formats heartbeat counts, slowest case, active hook, and recent step', () => {
		const line = renderProgressPulse(
			{
				event: 'heartbeat',
				done: 4,
				planned: 10,
				passed: 3,
				failed: 1,
				active: 2,
				slowest: '[unit] slow\rtest\nline',
				time: 10_000,
				pid: 1,
			},
			{ hook: 'beforeAll\rsetup', step: '[nav] click\nOpen' },
		)
		expect(line).not.toContain('\r')
		expect(line).not.toContain('\n')
		expect(line).toBe(
			'[0m10s] | 4/10 done | (3 passed, 1 failed, 2 active) | slowest: [unit] slow test line | hook: beforeAll setup | step: [nav] click Open',
		)
	})
})

describe('renderProgressSummary', () => {
	it('formats final run state, project totals, duration, and overhead', () => {
		const line = renderProgressSummary({
			pid: 1,
			wall: 1_000,
			state: 'passed',
			bail: 0,
			elapsed: 65_000,
			done: 3,
			planned: 3,
			exact: true,
			rate: 2.7,
			remaining: undefined,
			projects: [
				{
					name: 'unit',
					planned: 3,
					done: 3,
					passed: 2,
					failed: 0,
					skipped: 1,
					pending: 0,
					modules: 1,
					collected: 1,
				},
			],
			running: [],
			cancel: undefined,
			failures: [],
			overhead: 2.5,
			unhandled: [],
			spans: [],
		})
		expect(line).toBe('PASSED 3/3 (2 passed, 0 failed, 1 skipped) in 1m05s (overhead 2.5 ms)')
	})
})

describe('readHostLoad', () => {
	it('returns a frozen snapshot holding frozen processor pairs within their totals', () => {
		const load = readHostLoad()
		expect(Object.isFrozen(load)).toBe(true)
		expect(Object.isFrozen(load.processors)).toBe(true)
		expect(load.processors.length).toBeGreaterThan(0)
		expect(load.processors.every((pair) => Object.isFrozen(pair))).toBe(true)
		expect(load.processors.every(([busy, total]) => busy >= 0 && busy <= total)).toBe(true)
	})

	it('reports positive memory totals with free memory within the total', () => {
		const load = readHostLoad()
		expect(load.total).toBeGreaterThan(0)
		expect(load.free).toBeGreaterThanOrEqual(0)
		expect(load.free).toBeLessThanOrEqual(load.total)
		expect(load.resident).toBeGreaterThan(0)
	})
})

describe('computeHostBusy', () => {
	const memory = { free: 0, total: 0, resident: 0, own: 0 }

	it('computes the exact busy share across several processors', () => {
		const before: HostLoad = {
			processors: [
				[10, 100],
				[0, 100],
			],
			...memory,
		}
		const after: HostLoad = {
			processors: [
				[40, 200],
				[50, 200],
			],
			...memory,
		}
		expect(computeHostBusy(before, after)).toBe(0.4)
	})

	it('returns 0 when only idle time advances', () => {
		const before: HostLoad = { processors: [[20, 100]], ...memory }
		const after: HostLoad = { processors: [[20, 200]], ...memory }
		expect(computeHostBusy(before, after)).toBe(0)
	})

	it('returns 1 when all elapsed time is busy', () => {
		const before: HostLoad = { processors: [[20, 100]], ...memory }
		const after: HostLoad = { processors: [[120, 200]], ...memory }
		expect(computeHostBusy(before, after)).toBe(1)
	})

	it('returns NaN for identical readings', () => {
		const reading: HostLoad = { processors: [[20, 100]], ...memory }
		expect(computeHostBusy(reading, reading)).toBeNaN()
	})

	it('returns NaN when the total delta is negative', () => {
		const before: HostLoad = { processors: [[20, 100]], ...memory }
		const after: HostLoad = { processors: [[10, 50]], ...memory }
		expect(computeHostBusy(before, after)).toBeNaN()
	})

	it('returns NaN for empty processor lists', () => {
		const empty: HostLoad = { processors: [], ...memory }
		expect(computeHostBusy(empty, empty)).toBeNaN()
	})

	it('ignores extra processors absent from the earlier reading', () => {
		const before: HostLoad = { processors: [[10, 100]], ...memory }
		const after: HostLoad = {
			processors: [
				[40, 200],
				[500, 900],
			],
			...memory,
		}
		expect(computeHostBusy(before, after)).toBe(0.3)
	})

	it('clamps a negative busy delta to 0', () => {
		const before: HostLoad = { processors: [[10, 100]], ...memory }
		const after: HostLoad = { processors: [[5, 200]], ...memory }
		expect(computeHostBusy(before, after)).toBe(0)
	})

	it('clamps a busy delta past the elapsed total to 1', () => {
		const before: HostLoad = {
			processors: [
				[10, 100],
				[0, 100],
			],
			...memory,
		}
		const after: HostLoad = {
			processors: [
				[200, 150],
				[0, 160],
			],
			...memory,
		}
		expect(computeHostBusy(before, after)).toBe(1)
	})

	it('ignores extra processors missing from the later reading', () => {
		const before: HostLoad = {
			processors: [
				[10, 100],
				[0, 100],
			],
			...memory,
		}
		const after: HostLoad = { processors: [[40, 200]], ...memory }
		expect(computeHostBusy(before, after)).toBe(0.3)
	})

	it('returns 0 when the own time equals the busy delta', () => {
		const before: HostLoad = { processors: [[0, 100]], ...memory }
		const after: HostLoad = { processors: [[40, 200]], ...memory, own: 40 }
		expect(computeHostBusy(before, after)).toBe(0)
	})

	it('clamps to 0 when the own time exceeds the busy delta', () => {
		const before: HostLoad = { processors: [[0, 100]], ...memory }
		const after: HostLoad = { processors: [[40, 200]], ...memory, own: 90 }
		expect(computeHostBusy(before, after)).toBe(0)
	})

	it('deducts a partial own delta linearly', () => {
		const before: HostLoad = { processors: [[0, 100]], ...memory, own: 5 }
		const after: HostLoad = { processors: [[60, 200]], ...memory, own: 25 }
		expect(computeHostBusy(before, after)).toBe(0.4)
	})

	it('ignores a negative own delta', () => {
		const before: HostLoad = { processors: [[0, 100]], ...memory, own: 50 }
		const after: HostLoad = { processors: [[40, 200]], ...memory, own: 10 }
		expect(computeHostBusy(before, after)).toBe(0.4)
	})

	it('raises own across a worker-thread burn and keeps the excluded share bounded', async () => {
		const before = readHostLoad()
		const worker = new Worker('const end = Date.now() + 150; while (Date.now() < end) {}', {
			eval: true,
		})
		await once(worker, 'exit')
		const after = readHostLoad()
		expect(after.own).toBeGreaterThan(before.own)
		const share = computeHostBusy(before, after)
		expect(Number.isNaN(share) || (share >= 0 && share <= 1)).toBe(true)
	})

	it('returns NaN or a share within zero and one across two real readings', () => {
		const before = readHostLoad()
		alignLoopClock()
		const share = computeHostBusy(before, readHostLoad())
		expect(Number.isNaN(share) || (share >= 0 && share <= 1)).toBe(true)
	})
})
