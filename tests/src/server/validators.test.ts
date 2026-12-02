import { describe, expect, it } from 'vitest'
import { isProgressError, isProgressEvent } from '@src/server'
import { PROGRESS_BAIL_EVENTS, PROGRESS_LIVE_EVENTS } from '../../setupServer.js'

describe('isProgressError', () => {
	it('accepts a message with or without optional location, cause, and diff', () => {
		expect(isProgressError({ message: 'Error: refused' })).toBe(true)
		expect(isProgressError({ message: 'Error: refused', location: 'a.test.ts:1:2' })).toBe(true)
		expect(
			isProgressError({
				message: 'Error: failed import',
				cause: 'Error: isolated',
				diff: '- Expected\n+ Received',
			}),
		).toBe(true)
	})

	it('refuses a missing message, non-string optional fields, and a non-record', () => {
		expect(isProgressError({ location: 'a.test.ts:1:2' })).toBe(false)
		expect(isProgressError({ message: 'Error: refused', location: 4 })).toBe(false)
		expect(isProgressError({ message: 'Error: refused', cause: 4 })).toBe(false)
		expect(isProgressError({ message: 'Error: refused', diff: 4 })).toBe(false)
		expect(isProgressError('Error: refused')).toBe(false)
		expect(isProgressError(undefined)).toBe(false)
	})
})

describe('isProgressEvent', () => {
	it('accepts every event the fixtures carry', () => {
		const events = [...PROGRESS_BAIL_EVENTS, ...PROGRESS_LIVE_EVENTS]
		expect(new Set(events.map((event) => event.event))).toEqual(
			new Set(['init', 'start', 'collected', 'ready', 'case', 'cancel', 'module', 'end']),
		)
		expect(events.every((event) => isProgressEvent(JSON.parse(JSON.stringify(event))))).toBe(true)
	})

	it('refuses an unknown event, a missing stamp, and an off-domain state', () => {
		expect(isProgressEvent({ event: 'retry', time: 1, pid: 2 })).toBe(false)
		expect(isProgressEvent({ event: 'cancel', reason: 'test-failure', wall: 1, time: 2 })).toBe(
			false,
		)
		expect(
			isProgressEvent({
				event: 'case',
				project: 'unit',
				module: 'a.test.ts',
				id: 'a0',
				name: 'adds',
				state: 'flaky',
				time: 1,
				pid: 2,
			}),
		).toBe(false)
		expect(
			isProgressEvent({
				event: 'end',
				reason: 'cancelled',
				overhead: 1,
				unhandled: [],
				time: 1,
				pid: 2,
			}),
		).toBe(false)
		expect(isProgressEvent(null)).toBe(false)
		expect(isProgressEvent([])).toBe(false)
	})

	it('accepts a stage span with or without its optional duration and detail', () => {
		expect(
			isProgressEvent({
				event: 'span',
				category: 'stage',
				label: 'typecheck',
				phase: 'end',
				duration: 900,
				detail: 'src',
				time: 10,
				pid: 2,
			}),
		).toBe(true)
		expect(
			isProgressEvent({ event: 'span', category: 'stage', label: 'typecheck', time: 10, pid: 2 }),
		).toBe(true)
		expect(
			isProgressEvent({
				event: 'span',
				category: 'stage',
				label: 'typecheck',
				duration: '900',
				time: 10,
				pid: 2,
			}),
		).toBe(false)
		expect(
			isProgressEvent({ event: 'span', category: 'stages', label: 'typecheck', time: 10, pid: 2 }),
		).toBe(false)
	})

	it('accepts a case line without its optional duration, start, and errors', () => {
		expect(
			isProgressEvent({
				event: 'case',
				project: 'unit',
				module: 'a.test.ts',
				id: 'a0',
				name: 'adds',
				state: 'skipped',
				time: 1,
				pid: 2,
			}),
		).toBe(true)
	})

	it('accepts case retries, console, span, and heartbeat events and refuses malformed shapes', () => {
		expect(
			isProgressEvent({
				event: 'case',
				project: 'unit',
				module: 'a.test.ts',
				id: 'a0',
				name: 'flaky',
				state: 'passed',
				retries: 2,
				time: 10,
				pid: 2,
			}),
		).toBe(true)
		expect(
			isProgressEvent({
				event: 'console',
				stream: 'stdout',
				text: 'hello',
				project: 'unit',
				module: 'a.test.ts',
				id: 'a0',
				time: 10,
				pid: 2,
			}),
		).toBe(true)
		expect(isProgressEvent({ event: 'console', stream: 'other', text: 'x', time: 1, pid: 2 })).toBe(
			false,
		)
		expect(
			isProgressEvent({
				event: 'span',
				category: 'journey',
				label: 'click',
				phase: 'checkout',
				step: 'click Pay',
				duration: 12,
				detail: 'paid',
				time: 10,
				pid: 2,
			}),
		).toBe(true)
		expect(
			isProgressEvent({
				event: 'span',
				category: 'unknown',
				label: 'click',
				time: 10,
				pid: 2,
			}),
		).toBe(false)
		expect(
			isProgressEvent({
				event: 'heartbeat',
				done: 1,
				planned: 4,
				passed: 1,
				failed: 0,
				active: 1,
				slowest: 'slow test',
				time: 10_000,
				pid: 2,
			}),
		).toBe(true)
		expect(
			isProgressEvent({
				event: 'heartbeat',
				done: 1,
				planned: 4,
				passed: 1,
				failed: 0,
				time: 10_000,
				pid: 2,
			}),
		).toBe(false)
		expect(
			isProgressEvent({
				event: 'module',
				project: 'unit',
				module: 'a.test.ts',
				state: 'failed',
				duration: 10,
				errors: [{ message: 'Error: beforeAll boom', location: 'a.test.ts:2:9' }],
				time: 11,
				pid: 2,
			}),
		).toBe(true)
		expect(
			isProgressEvent({
				event: 'module',
				project: 'unit',
				module: 'a.test.ts',
				state: 'failed',
				duration: 10,
				errors: 'not-an-array',
				time: 11,
				pid: 2,
			}),
		).toBe(false)
	})
})
