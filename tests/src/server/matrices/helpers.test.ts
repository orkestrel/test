import { captureError } from '@src/core'
import { createScratch, listMatrices, readMatrices, readMatrix } from '@src/server'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const LAMPS_MD = [
	'# Lamps',
	'',
	'Whether a lamp is lit.',
	'',
	'## Reading',
	'',
	'- Each row concludes `lit`.',
	'',
	'## Axes',
	'',
	'| column | part      | from      |',
	'| ------ | --------- | --------- |',
	'| power  | condition | On switch |',
	'| lit    | outcome   | Status    |',
	'',
	'## Rows',
	'',
	'| id      | power | lit | why         | state | today |',
	'| ------- | ----- | --- | ----------- | ----- | ----- |',
	'| lamps-1 | on    | yes | Switch lit. | holds |       |',
].join('\n')

const DOORS_MD = [
	'# Doors',
	'',
	'Whether a door opens.',
	'',
	'## Reading',
	'',
	'- Each row concludes `open`.',
	'',
	'## Axes',
	'',
	'| column | part      | from      |',
	'| ------ | --------- | --------- |',
	'| key    | condition | Key state |',
	'| open   | outcome   | Access    |',
	'',
	'## Rows',
	'',
	'| id      | key   | open | why         | state | today |',
	'| ------- | ----- | ---- | ----------- | ----- | ----- |',
	'| doors-1 | valid | yes  | Valid opens. | holds |      |',
].join('\n')

describe('server matrix helpers', () => {
	it('lists and reads sorted Markdown matrix files from paths and file URLs', () => {
		const scratch = createScratch({
			files: {
				'matrices/lamps.md': LAMPS_MD,
				'matrices/doors.md': DOORS_MD,
				'matrices/notes.txt': 'ignored\n',
			},
		})
		try {
			const folder = join(scratch.path, 'matrices')
			expect(listMatrices(folder)).toStrictEqual(['doors', 'lamps'])
			expect(listMatrices(pathToFileURL(folder))).toStrictEqual(['doors', 'lamps'])

			const lamps = readMatrix(folder, 'lamps')
			expect(lamps.scope).toBe('lamps')
			expect(lamps.findings).toStrictEqual([])
			expect(lamps.rows).toHaveLength(1)

			const all = readMatrices(folder)
			expect(all.map(({ scope }) => scope)).toStrictEqual(['doors', 'lamps'])
		} finally {
			scratch.destroy()
		}
	})

	it('refuses traversal, empty scopes, and path separators when reading a matrix', () => {
		const scratch = createScratch({ files: { 'matrices/lamps.md': LAMPS_MD } })
		try {
			const folder = join(scratch.path, 'matrices')
			expect(captureError(() => readMatrix(folder, '../secret'))).toBeInstanceOf(Error)
			expect(captureError(() => readMatrix(folder, 'nested/lamps'))).toBeInstanceOf(Error)
			expect(captureError(() => readMatrix(folder, ''))).toBeInstanceOf(Error)
			expect(captureError(() => readMatrix(folder, '..'))).toBeInstanceOf(Error)
		} finally {
			scratch.destroy()
		}
	})
})
