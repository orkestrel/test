import type { JournalTrace } from '@src/browser'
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
})
