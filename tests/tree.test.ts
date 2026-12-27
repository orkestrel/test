import type { TLACase } from '@src/core'
import { join } from 'node:path'
import * as tla from 'tla'
import { describe, expect, it } from 'vitest'
import {
	appendMatrixConflict,
	buildMatrixDefinition,
	buildMatrixSubjects,
	collectMatrixOwed,
	dropMatrixRow,
	filterMatrixRows,
	MATRIX_STATES,
	renderMatrixFindings,
	renderTLAFindings,
	replaceMatrixOutcome,
	replaceMatrixWhy,
	requireValue,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixReason,
	scanMatrixSilent,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
} from '@src/core'
import {
	listMatrices,
	listTLASpecs,
	PROGRESS_RELATIONS,
	PROGRESS_STATES,
	readMatrix,
	readTLASpec,
	scanTLA,
	scanTLACitations,
} from '@src/server'
import {
	JOURNAL_EVENTS,
	JOURNAL_PHASES,
	PORTFOLIO_DOORS,
	PORTFOLIO_SLOTS,
	STORAGE_OPERATIONS,
	STORAGE_QUOTAS,
} from './setup.js'
import {
	buildProgressReporterGuards,
	collectMatrixRowCases,
	collectProgressReporterCases,
	collectProgressSemanticsCases,
	createMatrixReasonEngine,
	MATRIX_FIXTURES_DIRECTORY,
	MATRIX_SPOKEN_RULES,
	PROGRESS_DESTINATIONS,
	PROGRESS_REPORTER_EVENTS,
	PROGRESS_REPORTER_PHASES,
	TLA_CASES,
} from './setupServer.js'

const SCOPES = ['journal', 'portfolio', 'storage', 'progress', 'row'] as const
const TLA_DIRECTORY = join(import.meta.dirname, 'fixtures', 'tla')
const PACKAGE_ROOT = join(import.meta.dirname, '..')

describe('decision matrices', () => {
	it('discovers all five decision matrix scopes in the fixtures directory', () => {
		expect(listMatrices(MATRIX_FIXTURES_DIRECTORY)).toStrictEqual([
			'journal',
			'portfolio',
			'progress',
			'row',
			'storage',
		])
	})

	it.for(SCOPES)(
		'validates structure, owed status, and spoken prose for the %s matrix',
		async (scope) => {
			const matrix = await readMatrix(MATRIX_FIXTURES_DIRECTORY, scope)
			expect(scanMatrix(matrix)).toStrictEqual([])
			expect(collectMatrixOwed([matrix])).toStrictEqual([])
			expect(scanMatrixSpoken(matrix, requireValue(MATRIX_SPOKEN_RULES[scope]))).toStrictEqual([])
		},
	)

	it('proves state transitions across Journal, Portfolio, and ProgressReporter', async () => {
		const journal = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'journal')
		expect(
			scanMatrixTransitions(journal, {
				states: JOURNAL_PHASES,
				events: JOURNAL_EVENTS,
				initial: ['idle'],
			}),
		).toStrictEqual([])

		const portfolio = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'portfolio')
		expect(
			scanMatrixTransitions(portfolio, {
				states: PORTFOLIO_SLOTS,
				events: PORTFOLIO_DOORS,
				event: 'door',
				initial: ['unregistered', 'ready', 'pending'],
				terminal: ['unregistered', 'pending', 'observed'],
				guards: buildMatrixSubjects({
					enabled: [true, false],
					projection: ['all', 'selected', 'other'],
					unrolled: [true, false],
				}),
			}),
		).toStrictEqual([])

		const progress = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'progress')
		const reporterMatrix = filterMatrixRows(progress, (row) => row.section === 'Reporter lifecycle')
		expect(
			scanMatrixTransitions(reporterMatrix, {
				states: PROGRESS_REPORTER_PHASES,
				events: PROGRESS_REPORTER_EVENTS,
				initial: ['idle'],
				guards: buildProgressReporterGuards(),
			}),
		).toStrictEqual([])
	})

	it('grounds every matrix catalog axis in frozen source catalogs', async () => {
		const journal = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'journal')
		expect(scanMatrixUnlisted(journal, 'from', JOURNAL_PHASES)).toStrictEqual([])
		expect(scanMatrixUnlisted(journal, 'event', JOURNAL_EVENTS)).toStrictEqual([])

		const portfolio = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'portfolio')
		expect(scanMatrixUnlisted(portfolio, 'from', PORTFOLIO_SLOTS)).toStrictEqual([])
		expect(scanMatrixUnlisted(portfolio, 'door', PORTFOLIO_DOORS)).toStrictEqual([])

		const storage = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'storage')
		expect(scanMatrixUnlisted(storage, 'operation', STORAGE_OPERATIONS)).toStrictEqual([])
		expect(scanMatrixUnlisted(storage, 'quota', STORAGE_QUOTAS)).toStrictEqual([])

		const progress = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'progress')
		expect(scanMatrixUnlisted(progress, 'from', PROGRESS_REPORTER_PHASES)).toStrictEqual([])
		expect(scanMatrixUnlisted(progress, 'event', PROGRESS_REPORTER_EVENTS)).toStrictEqual([])
		expect(scanMatrixUnlisted(progress, 'destination', PROGRESS_DESTINATIONS)).toStrictEqual([])
		expect(scanMatrixUnlisted(progress, 'ended', PROGRESS_STATES)).toStrictEqual([])
		expect(scanMatrixUnlisted(progress, 'relation', PROGRESS_RELATIONS)).toStrictEqual([])

		const row = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'row')
		expect(scanMatrixUnlisted(row, 'keyword', [...MATRIX_STATES, 'other'])).toStrictEqual([])
	})

	it(
		'matches live ProgressReporter, computeProgressRun, and renderProgress behavior against progress.md',
		{ timeout: 60_000 },
		async () => {
			const progress = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'progress')
			const reporterCases = await collectProgressReporterCases()
			const semanticsCases = collectProgressSemanticsCases()
			const cases = [...reporterCases, ...semanticsCases]
			const reporterSubjects = reporterCases.map((entry) => entry.subject)
			const runSubjects = semanticsCases
				.filter((entry) => entry.subject.surface === 'run')
				.map((entry) => entry.subject)
			const failureSubjects = semanticsCases
				.filter((entry) => entry.subject.surface === 'failure')
				.map((entry) => entry.subject)
			const labelSubjects = semanticsCases
				.filter((entry) => entry.subject.surface === 'label')
				.map((entry) => entry.subject)

			expect(scanMatrixCases(progress, cases, 'ruled')).toStrictEqual([])
			expect(scanMatrixSilent(progress, reporterSubjects, 'to', 'ruled')).toStrictEqual([])
			expect(scanMatrixSilent(progress, reporterSubjects, 'writes', 'ruled')).toStrictEqual([])
			expect(scanMatrixSilent(progress, runSubjects, 'status', 'ruled')).toStrictEqual([])
			expect(scanMatrixSilent(progress, failureSubjects, 'classification', 'ruled')).toStrictEqual(
				[],
			)
			expect(scanMatrixSilent(progress, labelSubjects, 'label', 'ruled')).toStrictEqual([])
			expect(
				scanMatrixIdle(
					progress,
					cases.map((entry) => entry.subject),
					'ruled',
				),
			).toStrictEqual([])
		},
	)

	it('matches exhaustive live buildMatrixRow behavior across all 1,152 cells of row.md', async () => {
		const row = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'row')
		const cases = collectMatrixRowCases()
		const subjects = cases.map((entry) => entry.subject)
		expect(cases).toHaveLength(1_152)
		expect(scanMatrixCases(row, cases, 'ruled')).toStrictEqual([])
		expect(scanMatrixSilent(row, subjects, 'valid', 'ruled')).toStrictEqual([])
		expect(scanMatrixSilent(row, subjects, 'fault', 'ruled')).toStrictEqual([])
		expect(scanMatrixIdle(row, subjects, 'ruled')).toStrictEqual([])
		expect(renderMatrixFindings([])).toBe('')
	})

	it(
		'achieves exact parity with @orkestrel/reason across all five matrices',
		{ timeout: 60_000 },
		async () => {
			const engine = createMatrixReasonEngine()

			const journal = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'journal')
			expect(engine.validate(buildMatrixDefinition(journal, 'ruled')).valid).toBe(true)
			expect(
				scanMatrixReason(
					journal,
					buildMatrixSubjects({ from: JOURNAL_PHASES, event: JOURNAL_EVENTS }),
					engine,
					'ruled',
				),
			).toStrictEqual([])

			const portfolio = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'portfolio')
			expect(engine.validate(buildMatrixDefinition(portfolio, 'ruled')).valid).toBe(true)
			expect(
				scanMatrixReason(
					portfolio,
					buildMatrixSubjects({
						from: PORTFOLIO_SLOTS,
						door: PORTFOLIO_DOORS,
						enabled: [true, false],
						projection: ['all', 'selected', 'other'],
						unrolled: [true, false],
					}),
					engine,
					'ruled',
				),
			).toStrictEqual([])

			const storage = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'storage')
			expect(engine.validate(buildMatrixDefinition(storage, 'ruled')).valid).toBe(true)
			expect(
				scanMatrixReason(
					storage,
					buildMatrixSubjects({
						reads: [true, false],
						writes: [true, false],
						quota: STORAGE_QUOTAS,
						operation: STORAGE_OPERATIONS,
					}),
					engine,
					'ruled',
				),
			).toStrictEqual([])

			const progress = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'progress')
			expect(engine.validate(buildMatrixDefinition(progress, 'ruled')).valid).toBe(true)
			expect(
				scanMatrixReason(
					progress,
					[
						...buildMatrixSubjects({
							surface: ['reporter'],
							from: PROGRESS_REPORTER_PHASES,
							event: PROGRESS_REPORTER_EVENTS,
							destination: PROGRESS_DESTINATIONS,
						}),
						...collectProgressSemanticsCases().map((entry) => entry.subject),
					],
					engine,
					'ruled',
				),
			).toStrictEqual([])

			const row = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'row')
			expect(engine.validate(buildMatrixDefinition(row, 'ruled')).valid).toBe(true)
			expect(
				scanMatrixReason(
					row,
					collectMatrixRowCases().map((entry) => entry.subject),
					engine,
					'ruled',
				),
			).toStrictEqual([])
		},
	)

	it('detects planted structural, transition, catalog, spoken, and live-case faults', async () => {
		const journal = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'journal')
		const missingTransition = scanMatrixTransitions(dropMatrixRow(journal, 'journal-1'), {
			states: JOURNAL_PHASES,
			events: JOURNAL_EVENTS,
			initial: ['idle'],
		})
		expect(
			missingTransition.some((finding) => finding.detail.includes('missing transition cell')),
		).toBe(true)

		const unreachableState = scanMatrixTransitions(journal, {
			states: [...JOURNAL_PHASES, 'orphan'],
			events: JOURNAL_EVENTS,
			initial: ['idle'],
		})
		expect(unreachableState.some((finding) => finding.id === 'orphan')).toBe(true)

		expect(scanMatrixUnlisted(journal, 'event', [...JOURNAL_EVENTS, 'ghost'])).toStrictEqual([
			{
				id: 'ghost',
				rule: 'column',
				detail: 'no row names it as a event',
			},
		])

		const storage = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'storage')
		const conflictFindings = scanMatrix(
			appendMatrixConflict(storage, 'storage-1', 'outcome', 'denied'),
		)
		expect(
			conflictFindings.some((finding) => finding.id === 'storage-1' && finding.rule === 'conflict'),
		).toBe(true)

		const portfolio = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'portfolio')
		const badTarget = scanMatrixTransitions(
			replaceMatrixOutcome(portfolio, 'portfolio-1', 'to', 'ready'),
			{
				states: PORTFOLIO_SLOTS,
				events: PORTFOLIO_DOORS,
				event: 'door',
				initial: ['unregistered', 'ready', 'pending'],
				terminal: ['unregistered', 'pending', 'observed'],
				guards: buildMatrixSubjects({
					enabled: [true, false],
					projection: ['all', 'selected', 'other'],
					unrolled: [true, false],
				}),
			},
		)
		expect(
			badTarget.some((finding) => finding.detail.includes('terminal state transitions to ready')),
		).toBe(true)

		const row = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'row')
		const ungrounded = scanMatrixSpoken(
			replaceMatrixWhy(row, 'row-2', 'Rejects missing scope.'),
			requireValue(MATRIX_SPOKEN_RULES.row),
		)
		expect(
			ungrounded.some((finding) => finding.id === 'row-2' && finding.detail.includes('scope')),
		).toBe(true)

		const progress = await readMatrix(MATRIX_FIXTURES_DIRECTORY, 'progress')
		const corrupted = replaceMatrixOutcome(progress, 'progress-2', 'to', 'idle')
		expect(
			scanMatrixCases(corrupted, await collectProgressReporterCases(), 'ruled').some(
				(finding) =>
					finding.id === 'progress-2' && finding.detail.includes('reporter:idle+open+primary'),
			),
		).toBe(true)
	})
})

describe('TLA-ts concurrency models', () => {
	it('lists every tracked TLA-ts specification 1:1 with TLA_CASES', () => {
		const names = TLA_CASES.map((entry: TLACase) => entry.name)
		expect(listTLASpecs(TLA_DIRECTORY)).toStrictEqual(
			names.toSorted((left, right) => left.localeCompare(right, 'en')),
		)
	})

	it.for(TLA_CASES)(
		'verifies $name TLA-ts model and negative controls',
		{ timeout: 60_000 },
		async (entry) => {
			const source = readTLASpec(TLA_DIRECTORY, entry.name)
			expect(renderTLAFindings(scanTLACitations(PACKAGE_ROOT, entry, source))).toBe('')
			const result = await scanTLA(tla, entry, source)
			expect(renderTLAFindings(result.findings)).toBe('')
			expect(result.distinct).toBeGreaterThan(0)
		},
	)
})
