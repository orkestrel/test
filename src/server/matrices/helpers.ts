import type { Matrix } from '@src/core'
import { readdirSync, readFileSync } from 'node:fs'
import { sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isString } from '@orkestrel/contract'
import { parseMatrix } from '@src/core'
import { requireContained } from '../helpers.js'

/**
 * Lists sorted Markdown matrix scopes stored inside a directory.
 *
 * @param directory - The matrix fixture directory path or file URL.
 * @returns Sorted scope names with `.md` stripped.
 * @throws When the directory cannot be listed.
 */
export function listMatrices(directory: string | URL): readonly string[] {
	const root = isString(directory) ? directory : fileURLToPath(directory)
	return readdirSync(root)
		.filter((name) => name.endsWith('.md'))
		.map((name) => name.slice(0, -'.md'.length))
		.toSorted((left, right) => left.localeCompare(right, 'en'))
}

/**
 * Reads and parses one named Markdown matrix file inside a directory, refusing path traversal.
 *
 * @param directory - The matrix fixture directory path or file URL.
 * @param scope - The single-segment matrix scope name without `.md`.
 * @returns The parsed {@link Matrix}.
 * @throws When `scope` leaves `directory`, contains path separators, or cannot be read.
 */
export function readMatrix(directory: string | URL, scope: string): Matrix {
	if (
		scope === '' ||
		scope === '.' ||
		scope === '..' ||
		scope.includes('/') ||
		scope.includes('\\') ||
		scope.includes(sep)
	) {
		throw new Error(`Matrix scope must be a single path segment: ${scope}`)
	}
	const root = isString(directory) ? directory : fileURLToPath(directory)
	const target = requireContained(root, `${scope}.md`)
	return parseMatrix(scope, readFileSync(target, 'utf8'))
}

/**
 * Reads and parses every Markdown matrix file inside a directory in sorted scope order.
 *
 * @param directory - The matrix fixture directory path or file URL.
 * @returns Parsed {@link Matrix} records in sorted scope order.
 * @throws When the directory or any matrix file cannot be read.
 */
export function readMatrices(directory: string | URL): readonly Matrix[] {
	return listMatrices(directory).map((scope) => readMatrix(directory, scope))
}
