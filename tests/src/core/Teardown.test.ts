import { waitForDelay } from '../../../src/core/helpers.js'
import { Teardown } from '../../../src/core/Teardown.js'
import { describe, expect, it } from 'vitest'

describe('Teardown', () => {
	it('retains additions made during an earlier destruction', async () => {
		const teardown = new Teardown()
		const calls: string[] = []
		teardown.add(() => {
			calls.push('original')
			teardown.add(() => {
				calls.push('later')
			})
		})
		await teardown.destroy()
		expect(calls).toEqual(['original'])
		expect(teardown.count).toBe(1)
		await teardown.destroy()
		expect(calls).toEqual(['original', 'later'])
		expect(teardown.count).toBe(0)
	})

	it('serializes overlapping destroy calls so a second call waits for the first wave to finish', async () => {
		const teardown = new Teardown()
		const gate = Promise.withResolvers<void>()
		const events: string[] = []
		teardown.add(async () => {
			events.push('start')
			await gate.promise
			events.push('end')
		})
		const first = teardown.destroy()
		const second = teardown.destroy().then(() => {
			events.push('second-done')
		})
		await waitForDelay(10)
		expect(events).toEqual(['start'])
		gate.resolve()
		await Promise.all([first, second])
		expect(events).toEqual(['start', 'end', 'second-done'])
	})

	it('keeps handlers added during an active destruction serialized behind the active wave', async () => {
		const teardown = new Teardown()
		const gate = Promise.withResolvers<void>()
		const events: string[] = []
		teardown.add(async () => {
			events.push('first-start')
			teardown.add(() => {
				events.push('added')
			})
			await gate.promise
			events.push('first-end')
		})
		const first = teardown.destroy()
		const second = teardown.destroy()
		await waitForDelay(10)
		expect(events).toEqual(['first-start'])
		gate.resolve()
		await Promise.all([first, second])
		expect(events).toEqual(['first-start', 'first-end', 'added'])
		expect(teardown.count).toBe(0)
	})
})
