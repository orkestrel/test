import type { JournalTrace } from '@src/browser'
import { ContractError } from '@orkestrel/contract'
import { waitForDelay } from '@src/core'
import { Journal } from '../../../../src/browser/journeys/Journal.js'
import { describe, expect, it } from 'vitest'

describe('Journal', () => {
	it('records only while started and restores the console by identity', () => {
		const original = console.log
		const traces: JournalTrace[] = []
		const journal = new Journal({ sink: (trace) => traces.push(trace) })
		journal.record('click', 'Before', 'ignored')
		expect(journal.steps).toEqual([])
		try {
			journal.start()
			journal.phase('checkout')
			journal.record('click', 'Apply', 'accepted')
			const steps = journal.steps
			journal.start()
			expect(journal.steps).toEqual([])
			expect(steps).toEqual([
				{
					action: 'click',
					trigger: 'Apply',
					result: 'accepted',
					time: expect.any(Number),
					phase: 'checkout',
				},
			])
		} finally {
			journal.stop()
		}
		expect(console.log).toBe(original)
		journal.record('click', 'After', 'ignored')
		expect(journal.steps).toEqual([])
		expect(traces.map((trace) => trace.label)).toEqual(['start', 'phase', 'click', 'start', 'stop'])
	})

	it('stamps each step trace with the milliseconds since the previous step, measured afresh after start', async () => {
		const traces: JournalTrace[] = []
		const journal = new Journal({ sink: (trace) => traces.push(trace) })
		try {
			journal.start()
			// Each wait is the passage of time the step durations measure.
			await waitForDelay(40)
			journal.record('click', 'Open', 'opened')
			journal.phase('form')
			await waitForDelay(40)
			journal.record('type', 'Name', 'typed')
			journal.start()
			await waitForDelay(10)
			journal.record('click', 'Close', 'closed')
		} finally {
			journal.stop()
		}
		const steps = traces.flatMap((trace) =>
			trace.category === 'journey' && trace.step !== undefined
				? [{ time: trace.time, duration: trace.duration }]
				: [],
		)
		expect(steps).toHaveLength(3)
		const [opened, typed, closed] = steps
		expect(opened?.duration).toBe(opened?.time)
		expect(opened?.duration).toBeGreaterThanOrEqual(39)
		expect(typed?.duration).toBe((typed?.time ?? 0) - (opened?.time ?? 0))
		expect(typed?.duration).toBeGreaterThanOrEqual(39)
		expect(closed?.duration).toBe(closed?.time)
		expect(closed?.duration).toBeGreaterThanOrEqual(9)
		expect(
			traces
				.filter((trace) => ['start', 'phase', 'stop'].includes(trace.label))
				.map((trace) => [trace.label, Object.hasOwn(trace, 'duration')]),
		).toEqual([
			['start', false],
			['phase', false],
			['start', false],
			['stop', false],
		])
	})

	it('suppresses trace emission when trace is false', () => {
		const traces: JournalTrace[] = []
		const journal = new Journal({ sink: (trace) => traces.push(trace), trace: false })
		journal.start()
		journal.phase('setup')
		journal.record('click', 'Apply', 'accepted')
		journal.stop()
		expect(traces).toEqual([])
		expect(journal.steps).toHaveLength(1)
	})

	it('refuses an invalid sink or trace option with a ContractError', () => {
		for (const options of [{ sink: 'console' }, { trace: 'yes' }, { trace: null }]) {
			expect(() => Reflect.construct(Journal, [options])).toThrow(ContractError)
		}
		expect(new Journal({}).steps).toEqual([])
	})
})
