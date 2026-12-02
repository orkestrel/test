import {
	readAnimations,
	readStyle,
	releaseMedia,
	releasePane,
	settleCapture,
	stageMedia,
	stagePane,
} from '@src/browser'
import {
	parseMatrix,
	requireValue,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSilent,
	executeScenarios,
} from '@src/core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import journalMarkdown from '../../fixtures/matrices/journal.md?raw'
import portfolioMarkdown from '../../fixtures/matrices/portfolio.md?raw'
import storageMarkdown from '../../fixtures/matrices/storage.md?raw'
import {
	buildJournalScenarios,
	buildPortfolioScenarioFactory,
	buildPortfolioScenarios,
	collectJournalMatrixCases,
	collectPortfolioMatrixCases,
	collectStorageMatrixCases,
	createJournalScenarioContext,
	MOTION_CASES,
	MOTION_MARKUP,
	navigateMotion,
	resetFixtures,
	shootSettled,
} from '../../setupBrowser.js'

describe('a capture run that navigates under reduced motion and restores motion before the settle', () => {
	beforeEach(async () => {
		await stagePane(390, 844)
	})

	afterEach(async () => {
		resetFixtures()
		try {
			await releaseMedia()
		} finally {
			await releasePane()
		}
	})

	it.for(MOTION_CASES)(
		'shoots the frame a default-motion run shoots of the $fixture fixture',
		async ({ fixture, subject, property, full, reduced }) => {
			await stageMedia({ motion: true })
			const base = await navigateMotion(MOTION_MARKUP[fixture])
			expect(readStyle(requireValue(base.querySelector(subject)), property)).toBe(full)
			const expected = await shootSettled(base)
			await stageMedia({ motion: false })
			const stage = await navigateMotion(MOTION_MARKUP[fixture])
			const element = requireValue(stage.querySelector(subject))
			// The run navigated under the reduced-motion rule, so the restore has work to undo.
			expect(readStyle(element, property)).toBe(reduced)
			await stageMedia({ motion: true })
			expect(readStyle(element, property)).toBe(full)
			const actual = await shootSettled(stage)
			expect(actual === expected).toBe(true)
		},
	)

	it('shoots another frame of the rule fixture when the run settles under reduced motion without the restore', async () => {
		await stageMedia({ motion: true })
		const expected = await shootSettled(await navigateMotion(MOTION_MARKUP.rule))
		await stageMedia({ motion: false })
		const actual = await shootSettled(await navigateMotion(MOTION_MARKUP.rule))
		expect(actual === expected).toBe(false)
	})

	it('shoots another frame of the entrance fixture when the run restores motion after the settle, because the restore starts the entrance again', async () => {
		await stageMedia({ motion: true })
		const expected = await shootSettled(await navigateMotion(MOTION_MARKUP.entrance))
		await stageMedia({ motion: false })
		const stage = await navigateMotion(MOTION_MARKUP.entrance)
		const resume = await settleCapture({ budget: 2000 })
		try {
			await stageMedia({ motion: true })
			expect(readAnimations(stage).finite).toHaveLength(1)
			const actual = await page.screenshot({ element: stage, save: false })
			expect(actual === expected).toBe(false)
		} finally {
			resume()
		}
	})

	it('shoots another frame, even with the restore, where the page fixes a state at mount from the motion query', async () => {
		await stageMedia({ motion: true })
		const base = await navigateMotion(MOTION_MARKUP.mount)
		expect(base.dataset.motion).toBe('full')
		const expected = await shootSettled(base)
		await stageMedia({ motion: false })
		const stage = await navigateMotion(MOTION_MARKUP.mount)
		await stageMedia({ motion: true })
		expect(stage.dataset.motion).toBe('reduce')
		const actual = await shootSettled(stage)
		expect(actual === expected).toBe(false)
	})
})

const matrixViewport = Promise.withResolvers<readonly [number, number]>()

describe('browser matrix behavioral integration', () => {
	beforeAll(() => {
		matrixViewport.resolve([window.innerWidth, window.innerHeight])
	})

	afterAll(async () => {
		await page.viewport(...(await matrixViewport.promise))
	})

	afterEach(resetFixtures)

	it('proves live Journal behavior against journal.md and executes sequential Journal scenarios', async () => {
		const matrix = parseMatrix('journal', journalMarkdown)
		const cases = collectJournalMatrixCases()
		const subjects = cases.map((entry) => entry.subject)

		expect(scanMatrixCases(matrix, cases, 'ruled')).toStrictEqual([])
		expect(scanMatrixSilent(matrix, subjects, 'to', 'ruled')).toStrictEqual([])
		expect(scanMatrixSilent(matrix, subjects, 'recorded', 'ruled')).toStrictEqual([])
		expect(scanMatrixSilent(matrix, subjects, 'wrapped', 'ruled')).toStrictEqual([])
		expect(scanMatrixSilent(matrix, subjects, 'buffers', 'ruled')).toStrictEqual([])
		expect(scanMatrixIdle(matrix, subjects, 'ruled')).toStrictEqual([])

		await executeScenarios(buildJournalScenarios(), createJournalScenarioContext)
	})

	it('proves live WebStorage behavior across all 84 combinations of storage.md', () => {
		const matrix = parseMatrix('storage', storageMarkdown)
		const cases = collectStorageMatrixCases()
		const subjects = cases.map((entry) => entry.subject)

		expect(cases).toHaveLength(84)
		expect(scanMatrixCases(matrix, cases, 'ruled')).toStrictEqual([])
		expect(scanMatrixSilent(matrix, subjects, 'outcome', 'ruled')).toStrictEqual([])
		expect(scanMatrixSilent(matrix, subjects, 'remaining', 'ruled')).toStrictEqual([])
		expect(scanMatrixIdle(matrix, subjects, 'ruled')).toStrictEqual([])
	})

	it(
		'proves live Portfolio behavior against portfolio.md and executes sequential Portfolio scenarios',
		{ timeout: 60_000 },
		async () => {
			const directory = '../../../tmp/capture/integration'
			const matrix = parseMatrix('portfolio', portfolioMarkdown)
			const cases = await collectPortfolioMatrixCases(directory)
			const subjects = cases.map((entry) => entry.subject)

			expect(scanMatrixCases(matrix, cases, 'ruled')).toStrictEqual([])
			expect(scanMatrixSilent(matrix, subjects, 'to', 'ruled')).toStrictEqual([])
			expect(scanMatrixSilent(matrix, subjects, 'outcome', 'ruled')).toStrictEqual([])
			expect(scanMatrixSilent(matrix, subjects, 'writes', 'ruled')).toStrictEqual([])
			expect(scanMatrixIdle(matrix, subjects, 'ruled')).toStrictEqual([])

			await executeScenarios(buildPortfolioScenarios(), buildPortfolioScenarioFactory(directory))
		},
	)
})
