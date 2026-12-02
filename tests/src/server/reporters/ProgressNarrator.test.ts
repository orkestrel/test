import { describe, expect, it } from 'vitest'
import { waitForCondition } from '@src/core'
import { ProgressNarrator } from '@src/server'
import { createProgressStream } from '../../../setupServer.js'

describe('ProgressNarrator', () => {
	it('writes nothing and starts no timer in silent mode', async () => {
		const { stream, chunks } = createProgressStream({ isTTY: true, columns: 80 })
		const narrator = new ProgressNarrator({ mode: 'silent', stream, heartbeat: 20 })
		try {
			narrator.narrate({ event: 'init', version: 2, wall: 1_000, bail: 0, time: 0, pid: 1 })
			narrator.narrate({
				event: 'start',
				specifications: [{ project: 'unit', module: 'a.test.ts' }],
				time: 5,
				pid: 1,
			})
			narrator.narrate({
				event: 'collected',
				project: 'unit',
				module: 'a.test.ts',
				planned: 1,
				errors: [],
				time: 10,
				pid: 1,
			})
			narrator.narrate({
				event: 'case',
				project: 'unit',
				module: 'a.test.ts',
				id: 'c1',
				name: 'fails',
				state: 'failed',
				errors: [{ message: 'Error: hidden' }],
				time: 20,
				pid: 1,
			})
			narrator.narrate({
				event: 'end',
				reason: 'failed',
				overhead: 0.5,
				unhandled: [],
				time: 30,
				pid: 1,
			})
			expect(chunks).toEqual([])
		} finally {
			narrator.destroy()
		}
	})

	it('emits collection, failure diagnostics, slow warnings, project summary, and final summary in line mode', () => {
		const chunks: string[] = []
		const narrator = new ProgressNarrator({
			mode: 'line',
			slow: 100,
			heartbeat: 0,
			stream: { write: (chunk) => chunks.push(chunk) > 0 },
		})
		try {
			narrator.narrate({ event: 'init', version: 2, wall: 1_000, bail: 1, time: 0, pid: 1 })
			narrator.narrate({
				event: 'start',
				specifications: [{ project: 'unit', module: 'a.test.ts' }],
				time: 5,
				pid: 1,
			})
			narrator.narrate({
				event: 'collected',
				project: 'unit',
				module: 'a.test.ts',
				planned: 2,
				errors: [],
				time: 10,
				pid: 1,
			})
			narrator.narrate({
				event: 'ready',
				project: 'unit',
				id: 'c1',
				name: 'passes quietly',
				time: 15,
				pid: 1,
			})
			narrator.narrate({
				event: 'case',
				project: 'unit',
				module: 'a.test.ts',
				id: 'c1',
				name: 'passes quietly',
				state: 'passed',
				duration: 20,
				time: 35,
				pid: 1,
			})
			// Passing fast case emits no per-case line.
			expect(chunks.join('')).not.toContain('passes quietly')

			narrator.narrate({
				event: 'ready',
				project: 'unit',
				id: 'c2',
				name: 'fails loudly',
				time: 40,
				pid: 1,
			})
			narrator.narrate({
				event: 'console',
				stream: 'stdout',
				text: 'Bearer top-secret-token',
				project: 'unit',
				module: 'a.test.ts',
				id: 'c2',
				time: 45,
				pid: 1,
			})
			narrator.narrate({
				event: 'span',
				category: 'journey',
				label: 'click',
				phase: 'submit',
				step: 'click Save',
				detail: 'saved=false',
				project: 'unit',
				module: 'a.test.ts',
				id: 'c2',
				time: 50,
				pid: 1,
			})
			narrator.narrate({
				event: 'case',
				project: 'unit',
				module: 'a.test.ts',
				id: 'c2',
				name: 'fails loudly',
				state: 'failed',
				duration: 150,
				errors: [{ message: 'Error: refused', location: 'a.test.ts:10:5' }],
				time: 190,
				pid: 1,
			})
			narrator.narrate({
				event: 'module',
				project: 'unit',
				module: 'a.test.ts',
				state: 'failed',
				duration: 180,
				time: 195,
				pid: 1,
			})
			narrator.narrate({
				event: 'end',
				reason: 'failed',
				overhead: 1.25,
				unhandled: [],
				time: 200,
				pid: 1,
			})

			const output = chunks.join('')
			expect(output).not.toContain('\r')
			expect(output).not.toContain('\u001b[')
			expect(output).not.toContain('top-secret-token')
			expect(output).toContain('collected 2 cases across 1 project')
			expect(output).toContain('SLOW 0m00s [unit] a.test.ts > fails loudly')
			expect(output).toContain('FIRST 0m00s  [unit] a.test.ts > fails loudly')
			expect(output).toContain('Error: refused')
			expect(output).toContain('at a.test.ts:10:5')
			expect(output).toContain('[submit] click Save -> saved=false')
			expect(output).toContain('Bearer [REDACTED]')
			expect(output).toContain('[unit] 2/2 done: 1 passed, 1 failed, 0 skipped')
			expect(output).toContain(
				'FAILED 2/2 (1 passed, 1 failed, 0 skipped) in 0m00s (overhead 1.25 ms)',
			)
		} finally {
			narrator.destroy()
		}
	})

	it('emits unrefed heartbeats naming slowest active case, active hook, and last journey step', async () => {
		const chunks: string[] = []
		const narrator = new ProgressNarrator({
			mode: 'line',
			heartbeat: 30,
			stream: { write: (chunk) => chunks.push(chunk) > 0 },
		})
		try {
			narrator.narrate({ event: 'init', version: 2, wall: 1_000, bail: 0, time: 0, pid: 1 })
			narrator.narrate({
				event: 'ready',
				project: 'browser',
				id: 'slow-1',
				name: 'waits in hook',
				time: 10,
				pid: 1,
			})
			narrator.narrate({
				event: 'span',
				category: 'harness',
				label: 'beforeAll',
				phase: 'start',
				detail: 'suite setup',
				project: 'browser',
				module: 'a.test.ts',
				time: 12,
				pid: 1,
			})
			narrator.narrate({
				event: 'span',
				category: 'journey',
				label: 'fill',
				phase: 'login',
				step: 'fill Email',
				project: 'browser',
				module: 'a.test.ts',
				id: 'slow-1',
				time: 15,
				pid: 1,
			})
			await waitForCondition('heartbeat pulse is emitted', () =>
				chunks.some((chunk) => chunk.includes('slowest: [browser] waits in hook')),
			)
			const combined = chunks.join('')
			expect(combined).toContain('hook: beforeAll suite setup')
			expect(combined).toContain('step: [login] fill Email')
		} finally {
			narrator.destroy()
		}
	})

	it('throttles interactive TTY progress updates and clears the line before permanent diagnostics', () => {
		const chunks: string[] = []
		const narrator = new ProgressNarrator({
			mode: 'tty',
			heartbeat: 0,
			stream: { isTTY: true, columns: 80, write: (chunk) => chunks.push(chunk) > 0 },
			environment: {},
		})
		try {
			narrator.narrate({ event: 'init', version: 2, wall: 1_000, bail: 0, time: 0, pid: 1 })
			narrator.narrate({
				event: 'collected',
				project: 'unit',
				module: 'a.test.ts',
				planned: 3,
				errors: [],
				time: 5,
				pid: 1,
			})
			// Immediate subsequent ready/case updates within 100 ms throttle to one TTY bar render.
			narrator.narrate({ event: 'ready', project: 'unit', id: 'c1', name: 'one', time: 6, pid: 1 })
			narrator.narrate({
				event: 'case',
				project: 'unit',
				module: 'a.test.ts',
				id: 'c1',
				name: 'one',
				state: 'passed',
				duration: 1,
				time: 7,
				pid: 1,
			})
			const barWrites = chunks.filter((chunk) => chunk.startsWith('\r') && chunk.includes('\x1b[K'))
			expect(barWrites).toHaveLength(1)

			narrator.narrate({
				event: 'case',
				project: 'unit',
				module: 'a.test.ts',
				id: 'c2',
				name: 'two',
				state: 'failed',
				errors: [{ message: 'Error: broken' }],
				time: 8,
				pid: 1,
			})
			expect(chunks).toContain('\r\x1b[K')
			expect(chunks.some((chunk) => chunk.includes('Error: broken'))).toBe(true)

			narrator.narrate({
				event: 'end',
				reason: 'failed',
				overhead: 0.4,
				unhandled: [],
				time: 10,
				pid: 1,
			})
			const summary = chunks.at(-1) ?? ''
			expect(summary).toContain('FAILED')
			expect(summary).toContain('2/3 (1 passed, 1 failed, 0 skipped)')
		} finally {
			narrator.destroy()
		}
	})

	it('strips carriage returns from slow warnings, project headers, and unhandled errors in line mode', () => {
		const chunks: string[] = []
		const narrator = new ProgressNarrator({
			mode: 'line',
			slow: 10,
			heartbeat: 0,
			stream: { write: (chunk) => chunks.push(chunk) > 0 },
		})
		try {
			narrator.narrate({ event: 'init', version: 2, wall: 1_000, bail: 0, time: 0, pid: 1 })
			narrator.narrate({
				event: 'start',
				specifications: [{ project: 'unit\rspoof', module: 'a\r.test.ts' }],
				time: 5,
				pid: 1,
			})
			narrator.narrate({
				event: 'collected',
				project: 'unit\rspoof',
				module: 'a\r.test.ts',
				planned: 1,
				errors: [],
				time: 10,
				pid: 1,
			})
			narrator.narrate({
				event: 'case',
				project: 'unit\rspoof',
				module: 'a\r.test.ts',
				id: 'c1',
				name: 'fake\rspoof\nsecond',
				state: 'passed',
				duration: 25,
				time: 35,
				pid: 1,
			})
			narrator.narrate({
				event: 'module',
				project: 'unit\rspoof',
				module: 'a\r.test.ts',
				state: 'passed',
				duration: 30,
				time: 40,
				pid: 1,
			})
			narrator.narrate({
				event: 'end',
				reason: 'failed',
				overhead: 0.5,
				unhandled: [{ message: 'Error: bad\rspoof\nnext', location: 'a.ts:1:1\rspoof' }],
				time: 50,
				pid: 1,
			})
			const output = chunks.join('')
			expect(output).not.toContain('\r')
			expect(output).toContain('SLOW 0m00s [unit spoof] a .test.ts > fake spoof second')
			expect(output).toContain('[unit spoof] 1/1 done: 1 passed, 0 failed, 0 skipped')
			expect(output).toContain('Error: bad spoof next')
			expect(output).toContain('at a.ts:1:1 spoof')
		} finally {
			narrator.destroy()
		}
	})

	it('classifies post-cancel collection errors and failed cases without timings as bail', () => {
		const chunks: string[] = []
		const narrator = new ProgressNarrator({
			mode: 'line',
			heartbeat: 0,
			stream: { write: (chunk) => chunks.push(chunk) > 0 },
		})
		try {
			narrator.narrate({ event: 'init', version: 2, wall: 1_000, bail: 1, time: 0, pid: 1 })
			narrator.narrate({
				event: 'start',
				specifications: [
					{ project: 'unit', module: 'first.test.ts' },
					{ project: 'unit', module: 'broken.test.ts' },
				],
				time: 5,
				pid: 1,
			})
			narrator.narrate({
				event: 'collected',
				project: 'unit',
				module: 'first.test.ts',
				planned: 2,
				errors: [],
				time: 10,
				pid: 1,
			})
			narrator.narrate({
				event: 'case',
				project: 'unit',
				module: 'first.test.ts',
				id: 'c1',
				name: 'trigger failure',
				state: 'failed',
				duration: 5,
				start: 1_010,
				errors: [{ message: 'Error: first' }],
				time: 15,
				pid: 1,
			})
			narrator.narrate({ event: 'cancel', reason: 'test-failure', wall: 1_020, time: 20, pid: 1 })
			narrator.narrate({
				event: 'collected',
				project: 'unit',
				module: 'broken.test.ts',
				planned: 0,
				errors: [{ message: 'Error: broken import' }],
				time: 25,
				pid: 1,
			})
			narrator.narrate({
				event: 'case',
				project: 'unit',
				module: 'first.test.ts',
				id: 'c2',
				name: 'late failure without timing',
				state: 'failed',
				errors: [{ message: 'Error: after bail' }],
				time: 30,
				pid: 1,
			})
			const output = chunks.join('')
			expect(output).toContain('FIRST 0m00s  [unit] first.test.ts > trigger failure')
			expect(output).toContain('AFTER-BAIL 0m00s  [unit] broken.test.ts')
			expect(output).toContain(
				'AFTER-BAIL 0m00s  [unit] first.test.ts > late failure without timing',
			)
		} finally {
			narrator.destroy()
		}
	})

	it('renders error cause and redacted diff lines on failure diagnostics in line mode', () => {
		const chunks: string[] = []
		const narrator = new ProgressNarrator({
			mode: 'line',
			heartbeat: 0,
			stream: { write: (chunk) => chunks.push(chunk) > 0 },
		})
		try {
			narrator.narrate({ event: 'init', version: 2, wall: 1_000, bail: 0, time: 0, pid: 1 })
			narrator.narrate({
				event: 'collected',
				project: 'unit',
				module: 'setup.test.ts',
				planned: 0,
				errors: [
					{
						message: 'Error: Failed to import test file setup.test.ts',
						location: 'setup.ts:3:1',
						cause: 'Error: Not cross-origin isolated\rspoof',
						diff: '- Expected\n+ Received: Bearer top-secret\rspoof',
					},
				],
				time: 10,
				pid: 1,
			})
			const output = chunks.join('')
			expect(output).not.toContain('\r')
			expect(output).not.toContain('top-secret')
			expect(output).toContain('    caused by: Error: Not cross-origin isolated spoof')
			expect(output).toContain('    - Expected')
			expect(output).toContain('    + Received: Bearer [REDACTED] spoof')
		} finally {
			narrator.destroy()
		}
	})

	it('narrates module hook errors, increments project and summary failed tallies, and formats failures', () => {
		const chunks: string[] = []
		const narrator = new ProgressNarrator({
			mode: 'line',
			heartbeat: 0,
			stream: { write: (chunk) => chunks.push(chunk) > 0 },
		})
		try {
			narrator.narrate({ event: 'init', version: 2, wall: 1_000, bail: 0, time: 0, pid: 1 })
			narrator.narrate({
				event: 'start',
				specifications: [{ project: 'unit', module: 'hook.test.ts' }],
				time: 5,
				pid: 1,
			})
			narrator.narrate({
				event: 'collected',
				project: 'unit',
				module: 'hook.test.ts',
				planned: 1,
				errors: [],
				time: 10,
				pid: 1,
			})
			narrator.narrate({
				event: 'module',
				project: 'unit',
				module: 'hook.test.ts',
				state: 'failed',
				duration: 15,
				errors: [
					{ message: 'Error: module beforeAll boom', location: 'hook.test.ts:2:9' },
					{ message: 'Error: suite beforeAll boom', location: 'hook.test.ts:5:10' },
				],
				time: 20,
				pid: 1,
			})
			narrator.narrate({
				event: 'end',
				reason: 'failed',
				overhead: 0.4,
				unhandled: [],
				time: 25,
				pid: 1,
			})
			const output = chunks.join('')
			expect(output).toContain('FIRST 0m00s  [unit] hook.test.ts')
			expect(output).toContain('    Error: module beforeAll boom')
			expect(output).toContain('FAILED 0m00s  [unit] hook.test.ts')
			expect(output).toContain('    Error: suite beforeAll boom')
			expect(output).toContain('[unit] 0/1 done: 0 passed, 2 failed, 0 skipped')
			expect(output).toContain('FAILED 0/1 (0 passed, 2 failed, 0 skipped) in 0m00s')
		} finally {
			narrator.destroy()
		}
	})
})
