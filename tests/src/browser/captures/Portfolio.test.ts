import { ContractError } from '@orkestrel/contract'
import { Portfolio } from '../../../../src/browser/captures/Portfolio.js'
import { describe, expect, it } from 'vitest'

const VARIANTS_REFUSAL =
	'resolveOptions: variants must be an array of capture variants whose width and height are positive safe integers'

const VALID = {
	states: ['start-empty', 'answer-ideal'],
	variants: [{ name: 'dark-390', width: 390, height: 844 }],
	variant: 'dark-390',
	directory: 'tmp/capture/portfolio',
}

describe('Portfolio', () => {
	it('accepts the valid bag the refusal cases below each spoil by one field', () => {
		const portfolio = new Portfolio(VALID)
		expect(portfolio.variant).toBe('dark-390')
		expect(portfolio.files).toStrictEqual([
			'start-empty--dark-390.png',
			'answer-ideal--dark-390.png',
		])
	})

	it.each([
		['undefined', undefined],
		['null', null],
		['a string', 'options'],
		['an array', []],
		['an empty bag', {}],
	])('refuses an options bag that is %s with a ContractError', (_label, options) => {
		expect(() => Reflect.construct(Portfolio, [options])).toThrow(ContractError)
	})

	it('refuses an unknown key with a ContractError', () => {
		expect(() => Reflect.construct(Portfolio, [{ ...VALID, extra: true }])).toThrow(ContractError)
	})

	it.each([
		['states is not an array', { states: 'start-empty' }],
		['states holds a non-string element', { states: ['start-empty', 1] }],
		['states is missing', { states: undefined }],
		['state is not a string', { state: 1 }],
		['variants is not an array', { variants: 'dark-390' }],
		['variants is missing', { variants: undefined }],
		['a variant is null', { variants: [null] }],
		// An array carrying every field passes each property check, so only `isRecord(entry)` refuses it.
		[
			'a variant is an array carrying the fields of a record',
			{ variants: [Object.assign([], { name: 'dark-390', width: 390, height: 844 })] },
		],
		['a variant name is not a string', { variants: [{ name: 1, width: 390, height: 844 }] }],
		[
			'a variant width is a string',
			{ variants: [{ name: 'dark-390', width: '390', height: 844 }] },
		],
		[
			'a variant height is a string',
			{ variants: [{ name: 'dark-390', width: 390, height: '844' }] },
		],
		[
			'a variant apply is not a function',
			{ variants: [{ name: 'dark-390', width: 390, height: 844, apply: 'dark' }] },
		],
		['variant is not a string', { variant: 390 }],
		['variant is missing', { variant: undefined }],
		['directory is not a string', { directory: 1 }],
		['directory is missing', { directory: undefined }],
		['scope is not a function', { scope: 'start' }],
		['enabled is not a boolean', { enabled: 'yes' }],
		['unrolled is not a boolean', { unrolled: 1 }],
	])('refuses a bag whose %s with a ContractError', (_label, fault) => {
		expect(() => Reflect.construct(Portfolio, [{ ...VALID, ...fault }])).toThrow(ContractError)
	})

	it.each([
		['zero', 0],
		['negative', -1],
		['NaN', Number.NaN],
		['fractional', 1.5],
		['infinite', Number.POSITIVE_INFINITY],
		['beyond the safe integers', Number.MAX_SAFE_INTEGER + 1],
	])(
		'refuses a variant dimension that is %s with the exact positive-safe-integer limit',
		(_label, size) => {
			for (const field of ['width', 'height']) {
				const variants = [{ name: 'dark-390', width: 390, height: 844, [field]: size }]
				expect(() => Reflect.construct(Portfolio, [{ ...VALID, variants }])).toThrow(ContractError)
				expect(() => Reflect.construct(Portfolio, [{ ...VALID, variants }])).toThrow(
					expect.objectContaining({ name: 'ContractError', message: VARIANTS_REFUSAL }),
				)
			}
		},
	)

	it('accepts the smallest and the largest positive safe integer for width and height', () => {
		for (const field of ['width', 'height']) {
			for (const size of [1, Number.MAX_SAFE_INTEGER]) {
				const variants = [{ name: 'dark-390', width: 390, height: 844, [field]: size }]
				expect(new Portfolio({ ...VALID, variants }).variant).toBe('dark-390')
			}
		}
	})

	it.each([
		['variant', { variant: 'dark-1440' }, 'Capture variant "dark-1440" is not registered'],
		['state', { state: 'answer-partial' }, 'Capture state "answer-partial" is not registered'],
	])(
		'refuses an unregistered %s with a plain Error, not a ContractError',
		(_label, fault, message) => {
			expect(() => Reflect.construct(Portfolio, [{ ...VALID, ...fault }])).toThrow(Error)
			expect(() => Reflect.construct(Portfolio, [{ ...VALID, ...fault }])).toThrow(
				new Error(message),
			)
			expect(() => Reflect.construct(Portfolio, [{ ...VALID, ...fault }])).not.toThrow(
				ContractError,
			)
		},
	)
})
