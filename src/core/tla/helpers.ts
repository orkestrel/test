import type { TLACitationSet, TLAFinding } from './types.js'
import { TLA_MUTATOR_METHODS, TLA_UNBOUNDED_TYPES } from './constants.js'

/**
 * Extracts `// Traces:` and `// Contract boundary:` source citations from a TLA-ts spec header.
 *
 * @param source - The raw TypeScript spec text.
 * @returns The collected trace and contract citations in file order.
 */
export function extractTLACitations(source: string): TLACitationSet {
	const citationPattern =
		/(?:src|app|tests|studies)\/[A-Za-z0-9_./-]+\.[A-Za-z]+(?::\d+(?:-\d+)?)?/gu
	const lines = source.split(/\r?\n/u)
	const traces: string[] = []
	const contracts: string[] = []
	const state: { section: 'none' | 'traces' | 'contract' } = { section: 'none' }
	for (const line of lines) {
		if (state.section === 'none' && (/^\s*$/u.test(line) || /^\s*import\s+type\b/u.test(line))) {
			continue
		}
		if (!/^\s*\/\//u.test(line)) break
		const body = line.replace(/^\s*\/\/\s?/u, '')
		if (/^Traces\s*:/iu.test(body)) {
			state.section = 'traces'
			for (const match of body.matchAll(citationPattern)) traces.push(match[0])
			continue
		}
		if (/^Contract boundary\s*:/iu.test(body)) {
			state.section = 'contract'
			for (const match of body.matchAll(citationPattern)) contracts.push(match[0])
			continue
		}
		if (/^[A-Za-z][A-Za-z\s]*:/u.test(body)) {
			state.section = 'none'
			continue
		}
		if (state.section === 'traces') {
			for (const match of body.matchAll(citationPattern)) traces.push(match[0])
		} else if (state.section === 'contract') {
			for (const match of body.matchAll(citationPattern)) contracts.push(match[0])
		}
	}
	return Object.freeze({
		traces: Object.freeze(traces),
		contracts: Object.freeze(contracts),
	})
}

/**
 * Scans a TLA-ts specification statically for rules that prevent silent skips and vacuous models.
 *
 * @param name - The spec stem name reported in findings.
 * @param source - The raw TypeScript specification text.
 * @returns Every static finding discovered, empty when clean.
 */
export function scanTLASource(name: string, source: string): readonly TLAFinding[] {
	const findings: TLAFinding[] = []
	const unboundedSet = new Set<string>(TLA_UNBOUNDED_TYPES)
	const mutatorSet = new Set<string>(TLA_MUTATOR_METHODS)
	const stripped = { sanitized: '', offsetSource: '' }

	for (const keepStrings of [false, true]) {
		const lex: {
			index: number
			mode: 'code' | 'line' | 'block' | 'single' | 'double' | 'template'
		} = { index: 0, mode: 'code' }
		const out: string[] = []
		while (lex.index < source.length) {
			const ch = source[lex.index] ?? ''
			const next = source[lex.index + 1] ?? ''
			if (lex.mode === 'code') {
				if (ch === '/' && next === '/') {
					out.push('  ')
					lex.index += 2
					lex.mode = 'line'
				} else if (ch === '/' && next === '*') {
					out.push('  ')
					lex.index += 2
					lex.mode = 'block'
				} else if (ch === "'") {
					out.push(keepStrings ? ch : ' ')
					lex.index += 1
					lex.mode = 'single'
				} else if (ch === '"') {
					out.push(keepStrings ? ch : ' ')
					lex.index += 1
					lex.mode = 'double'
				} else if (ch === '`') {
					out.push(keepStrings ? ch : ' ')
					lex.index += 1
					lex.mode = 'template'
				} else {
					out.push(ch)
					lex.index += 1
				}
			} else if (lex.mode === 'line') {
				if (ch === '\n') {
					out.push('\n')
					lex.mode = 'code'
				} else {
					out.push(' ')
				}
				lex.index += 1
			} else if (lex.mode === 'block') {
				if (ch === '*' && next === '/') {
					out.push('  ')
					lex.index += 2
					lex.mode = 'code'
				} else {
					out.push(ch === '\n' ? '\n' : ' ')
					lex.index += 1
				}
			} else {
				const quote = lex.mode === 'single' ? "'" : lex.mode === 'double' ? '"' : '`'
				if (ch === '\\') {
					out.push(keepStrings ? ch + next : '  ')
					lex.index += 2
				} else if (ch === quote) {
					out.push(keepStrings ? ch : ' ')
					lex.index += 1
					lex.mode = 'code'
				} else {
					out.push(keepStrings ? ch : ch === '\n' ? '\n' : ' ')
					lex.index += 1
				}
			}
		}
		if (keepStrings) stripped.offsetSource = out.join('')
		else stripped.sanitized = out.join('')
	}

	const sanitized = stripped.sanitized
	const offsetSource = stripped.offsetSource

	if (
		/^\s*import\s+(?!type\b)/mu.test(sanitized) ||
		/\bimport\s*\(/u.test(sanitized) ||
		/\brequire\s*\(/u.test(sanitized)
	) {
		findings.push({
			name,
			rule: 'import',
			detail:
				'Spec must be single-file with zero value imports (import type only) to stay hermetic.',
		})
	}

	const exitFlag = { found: false }
	for (const match of sanitized.matchAll(/\bprocess\s*\.\s*exit\s*\(\s*0\s*\)/gu)) {
		const lineStart = sanitized.lastIndexOf('\n', match.index) + 1
		const before = sanitized.slice(lineStart, match.index)
		if (!/^\s*(?:return\s+)?$/u.test(before)) continue

		const prevState = { guarded: false }
		if (lineStart > 0) {
			const preceding = sanitized.slice(0, lineStart - 1).split('\n')
			const lineCursor = { index: preceding.length - 1 }
			while (lineCursor.index >= 0) {
				const trimmed = (preceding[lineCursor.index] ?? '').trim()
				lineCursor.index -= 1
				if (trimmed.length === 0) continue
				if (!trimmed.endsWith(';') && !trimmed.endsWith('{') && !trimmed.endsWith('}')) {
					prevState.guarded = /\b(?:if|else|switch|case|while|for)\b/u.test(trimmed)
				}
				break
			}
		}
		if (prevState.guarded) continue

		const blockState = { guarded: false, searchFrom: match.index - 1 }
		while (!blockState.guarded) {
			const walk = { index: blockState.searchFrom, depth: 0, brace: -1 }
			while (walk.index >= 0) {
				const ch = sanitized[walk.index]
				if (ch === '}') walk.depth += 1
				else if (ch === '{') {
					if (walk.depth === 0) {
						walk.brace = walk.index
						break
					}
					walk.depth -= 1
				}
				walk.index -= 1
			}
			if (walk.brace < 0) break
			const head = { index: walk.brace - 1 }
			while (head.index >= 0 && /\s/u.test(sanitized[head.index] ?? '')) head.index -= 1
			if (head.index >= 0) {
				if (sanitized[head.index] === ')') {
					const paren = { index: head.index, depth: 0, start: -1 }
					while (paren.index >= 0) {
						const ch = sanitized[paren.index]
						if (ch === ')') paren.depth += 1
						else if (ch === '(') {
							paren.depth -= 1
							if (paren.depth === 0) {
								paren.start = paren.index
								break
							}
						}
						paren.index -= 1
					}
					if (paren.start >= 0) {
						const beforeParen = sanitized.slice(Math.max(0, paren.start - 32), paren.start)
						if (/\b(?:if|while|for|switch)\s*$/u.test(beforeParen)) {
							blockState.guarded = true
							break
						}
					}
				} else {
					const beforeWord = sanitized.slice(Math.max(0, head.index - 16), head.index + 1)
					if (/\b(?:else|try|catch|finally)\s*$/u.test(beforeWord)) {
						blockState.guarded = true
						break
					}
				}
			}
			blockState.searchFrom = walk.brace - 1
		}
		if (!blockState.guarded) {
			exitFlag.found = true
			break
		}
	}
	if (exitFlag.found) {
		findings.push({
			name,
			rule: 'exit',
			detail: 'Unconditional process.exit(0) silently forces CHECK_DEADLOCK FALSE inside tla.',
		})
	}

	if (extractTLACitations(source).traces.length === 0) {
		findings.push({
			name,
			rule: 'header',
			detail: 'Spec header must include at least one // Traces: source path citation.',
		})
	}

	const exportFnPattern = /export\s+function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/gu
	for (const match of offsetSource.matchAll(exportFnPattern)) {
		const fnName = match[1]
		const paramsRaw = match[2] ?? ''
		if (fnName === undefined || paramsRaw.trim().length === 0) continue

		const params: string[] = []
		const split = { start: 0, index: 0, depth: 0 }
		while (split.index < paramsRaw.length) {
			const ch = paramsRaw[split.index]
			if (ch === '(' || ch === '{' || ch === '[' || ch === '<') split.depth += 1
			else if (ch === ')' || ch === '}' || ch === ']' || ch === '>') {
				split.depth = Math.max(0, split.depth - 1)
			} else if (ch === ',' && split.depth === 0) {
				const part = paramsRaw.slice(split.start, split.index).trim()
				if (part.length > 0) params.push(part)
				split.start = split.index + 1
			}
			split.index += 1
		}
		const tail = paramsRaw.slice(split.start).trim()
		if (tail.length > 0) params.push(tail)

		for (const param of params) {
			const colonIndex = param.indexOf(':')
			if (colonIndex < 0) {
				findings.push({
					name,
					rule: 'unbounded',
					detail: `Exported function ${fnName} has untyped parameter "${param}".`,
				})
				continue
			}
			const paramName = param.slice(0, colonIndex).trim()
			const rawType = param.slice(colonIndex + 1)
			const def = { index: 0, depth: 0, cut: rawType.length }
			while (def.index < rawType.length) {
				const ch = rawType[def.index]
				if (ch === '(' || ch === '{' || ch === '[' || ch === '<') def.depth += 1
				else if (ch === ')' || ch === '}' || ch === ']' || ch === '>') {
					def.depth = Math.max(0, def.depth - 1)
				} else if (ch === '=' && def.depth === 0 && rawType[def.index + 1] !== '>') {
					def.cut = def.index
					break
				}
				def.index += 1
			}
			const queue: string[] = [rawType.slice(0, def.cut).trim()]
			const hit: { token: string | undefined } = { token: undefined }
			while (queue.length > 0 && hit.token === undefined) {
				const current = queue.shift()
				if (current === undefined) break
				const u = { start: 0, index: 0, depth: 0 }
				const members: string[] = []
				while (u.index < current.length) {
					const ch = current[u.index]
					if (ch === '(' || ch === '{' || ch === '[' || ch === '<') u.depth += 1
					else if (ch === ')' || ch === '}' || ch === ']' || ch === '>') {
						u.depth = Math.max(0, u.depth - 1)
					} else if (ch === '|' && u.depth === 0) {
						const part = current.slice(u.start, u.index).trim()
						if (part.length > 0) members.push(part)
						u.start = u.index + 1
					}
					u.index += 1
				}
				const last = current.slice(u.start).trim()
				if (last.length > 0) members.push(last)

				for (const member of members) {
					if (
						(member.startsWith("'") && member.endsWith("'")) ||
						(member.startsWith('"') && member.endsWith('"')) ||
						/^-?\d+(?:\.\d+)?$/u.test(member) ||
						member === 'true' ||
						member === 'false' ||
						member === 'null' ||
						member === 'undefined'
					) {
						continue
					}
					const trimmed = member.replace(/\s*\[\s*\]$/u, '').trim()
					if (unboundedSet.has(trimmed)) {
						hit.token = member
						break
					}
					const genericMatch =
						/^(?:readonly\s+)?(?:Array|ReadonlyArray|Set|Map|Record)\s*<([\s\S]+)>$/u.exec(
							member.trim(),
						)
					if (genericMatch?.[1] !== undefined) {
						const argsText = genericMatch[1]
						const g = { start: 0, index: 0, depth: 0 }
						while (g.index < argsText.length) {
							const ch = argsText[g.index]
							if (ch === '(' || ch === '{' || ch === '[' || ch === '<') g.depth += 1
							else if (ch === ')' || ch === '}' || ch === ']' || ch === '>') {
								g.depth = Math.max(0, g.depth - 1)
							} else if (ch === ',' && g.depth === 0) {
								const arg = argsText.slice(g.start, g.index).trim()
								if (arg.length > 0) queue.push(arg)
								g.start = g.index + 1
							}
							g.index += 1
						}
						const lastArg = argsText.slice(g.start).trim()
						if (lastArg.length > 0) queue.push(lastArg)
					}
				}
			}
			if (hit.token !== undefined) {
				findings.push({
					name,
					rule: 'unbounded',
					detail: `Exported function ${fnName} parameter "${paramName}" uses unbounded type "${hit.token}".`,
				})
			}
		}
	}

	const stateMatch = /(?:^|\n)\s*const\s+state(?:\s*:\s*[^=]+)?\s*=\s*\{/u.exec(sanitized)
	if (stateMatch !== null) {
		const openIndex = stateMatch.index + stateMatch[0].length - 1
		const braceScan = { index: openIndex, depth: 0, close: -1 }
		while (braceScan.index < sanitized.length) {
			const ch = sanitized[braceScan.index]
			if (ch === '{') braceScan.depth += 1
			else if (ch === '}') {
				braceScan.depth -= 1
				if (braceScan.depth === 0) {
					braceScan.close = braceScan.index
					break
				}
			}
			braceScan.index += 1
		}
		if (braceScan.close > openIndex) {
			const body = sanitized.slice(openIndex + 1, braceScan.close)
			const fields: string[] = []
			const s = { start: 0, index: 0, depth: 0 }
			const entries: string[] = []
			while (s.index < body.length) {
				const ch = body[s.index]
				if (ch === '(' || ch === '{' || ch === '[' || ch === '<') s.depth += 1
				else if (ch === ')' || ch === '}' || ch === ']' || ch === '>') {
					s.depth = Math.max(0, s.depth - 1)
				} else if (ch === ',' && s.depth === 0) {
					const part = body.slice(s.start, s.index).trim()
					if (part.length > 0) entries.push(part)
					s.start = s.index + 1
				}
				s.index += 1
			}
			const tailEntry = body.slice(s.start).trim()
			if (tailEntry.length > 0) entries.push(tailEntry)
			for (const entry of entries) {
				const keyMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?::|$)/u.exec(entry)
				if (keyMatch?.[1] !== undefined) fields.push(keyMatch[1])
			}

			if (fields.length > 0) {
				const reads = new Set<string>()
				const writes = new Set<string>()
				const mutating = new Map<string, ReadonlySet<number>>()
				const fnPattern = /(?:^|\n)\s*function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)[^{]*\{/gu
				for (const match of sanitized.matchAll(fnPattern)) {
					const fnName = match[1]
					const paramsRaw = match[2] ?? ''
					if (fnName === undefined || paramsRaw.trim().length === 0) continue
					const fnOpen = match.index + match[0].length - 1
					const fnScan = { index: fnOpen, depth: 0, close: -1 }
					while (fnScan.index < sanitized.length) {
						const ch = sanitized[fnScan.index]
						if (ch === '{') fnScan.depth += 1
						else if (ch === '}') {
							fnScan.depth -= 1
							if (fnScan.depth === 0) {
								fnScan.close = fnScan.index
								break
							}
						}
						fnScan.index += 1
					}
					if (fnScan.close < 0) continue
					const fnBody = sanitized.slice(fnOpen + 1, fnScan.close)
					const params: string[] = []
					const ps = { start: 0, index: 0, depth: 0 }
					while (ps.index < paramsRaw.length) {
						const ch = paramsRaw[ps.index]
						if (ch === '(' || ch === '{' || ch === '[' || ch === '<') ps.depth += 1
						else if (ch === ')' || ch === '}' || ch === ']' || ch === '>') {
							ps.depth = Math.max(0, ps.depth - 1)
						} else if (ch === ',' && ps.depth === 0) {
							const part = paramsRaw.slice(ps.start, ps.index).trim()
							if (part.length > 0) params.push(part)
							ps.start = ps.index + 1
						}
						ps.index += 1
					}
					const tailParam = paramsRaw.slice(ps.start).trim()
					if (tailParam.length > 0) params.push(tailParam)
					const mutated = new Set<number>()
					for (const [index, param] of params.entries()) {
						const paramName = /^([A-Za-z_][A-Za-z0-9_]*)/u.exec(param)?.[1]
						if (paramName === undefined) continue
						for (const ref of fnBody.matchAll(new RegExp(`\\b${paramName}\\b`, 'gu'))) {
							const sub = { index: ref.index + ref[0].length }
							while (sub.index < fnBody.length) {
								const probe = { index: sub.index }
								while (probe.index < fnBody.length && /\s/u.test(fnBody[probe.index] ?? '')) {
									probe.index += 1
								}
								if (fnBody[probe.index] !== '[') break
								probe.index += 1
								const br = { depth: 1 }
								while (probe.index < fnBody.length && br.depth > 0) {
									const ch = fnBody[probe.index]
									if (ch === '[') br.depth += 1
									else if (ch === ']') br.depth -= 1
									probe.index += 1
								}
								if (br.depth !== 0) break
								sub.index = probe.index
							}
							if (sub.index === ref.index + ref[0].length) {
								const after = fnBody.slice(sub.index, Math.min(fnBody.length, sub.index + 32))
								const mutatorMatch = /^\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/u.exec(after)
								if (mutatorMatch?.[1] !== undefined && mutatorSet.has(mutatorMatch[1])) {
									mutated.add(index)
								}
								continue
							}
							const after = fnBody.slice(sub.index, Math.min(fnBody.length, sub.index + 16))
							if (/^\s*(?:\+|-|\*|\/|%|&|\||\^|\?\?|&&|\|\|)?=(?!=)|^\s*(?:\+\+|--)/u.test(after)) {
								mutated.add(index)
							}
						}
					}
					if (mutated.size > 0) mutating.set(fnName, mutated)
				}

				if (mutating.size > 0) {
					for (const match of sanitized.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(([^()]*)\)/gu)) {
						const fnName = match[1]
						const argsRaw = match[2] ?? ''
						if (fnName === undefined) continue
						const indices = mutating.get(fnName)
						if (indices === undefined) continue
						const args: string[] = []
						const as = { start: 0, index: 0, depth: 0 }
						while (as.index < argsRaw.length) {
							const ch = argsRaw[as.index]
							if (ch === '(' || ch === '{' || ch === '[' || ch === '<') as.depth += 1
							else if (ch === ')' || ch === '}' || ch === ']' || ch === '>') {
								as.depth = Math.max(0, as.depth - 1)
							} else if (ch === ',' && as.depth === 0) {
								const part = argsRaw.slice(as.start, as.index).trim()
								if (part.length > 0) args.push(part)
								as.start = as.index + 1
							}
							as.index += 1
						}
						const tailArg = argsRaw.slice(as.start).trim()
						if (tailArg.length > 0) args.push(tailArg)
						for (const index of indices) {
							const arg = args[index]
							if (arg === undefined) continue
							const stateArg = /^state\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)$/u.exec(arg)
							if (stateArg?.[1] !== undefined) writes.add(stateArg[1])
						}
					}
				}

				for (const match of sanitized.matchAll(/\bstate\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)/gu)) {
					const field = match[1]
					if (field === undefined) continue
					const start = match.index
					const sub = { index: start + match[0].length }
					while (sub.index < sanitized.length) {
						const probe = { index: sub.index }
						while (probe.index < sanitized.length && /\s/u.test(sanitized[probe.index] ?? '')) {
							probe.index += 1
						}
						if (sanitized[probe.index] !== '[') break
						probe.index += 1
						const br = { depth: 1 }
						while (probe.index < sanitized.length && br.depth > 0) {
							const ch = sanitized[probe.index]
							if (ch === '[') br.depth += 1
							else if (ch === ']') br.depth -= 1
							probe.index += 1
						}
						if (br.depth !== 0) break
						sub.index = probe.index
					}
					const before = sanitized.slice(Math.max(0, start - 6), start)
					const after = sanitized.slice(sub.index, Math.min(sanitized.length, sub.index + 32))
					const isPrefixInc = /(?:\+\+|--)\s*$/u.test(before)
					const isPostfixInc = /^\s*(?:\+\+|--)/u.test(after)
					const isCompoundAssign = /^\s*(?:\+|-|\*|\/|%|&|\||\^|\?\?|&&|\|\|)?=(?!=)/u.test(after)
					const mutatorMatch = /^\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/u.exec(after)
					const isMutatorCall = mutatorMatch?.[1] !== undefined && mutatorSet.has(mutatorMatch[1])
					if (isPrefixInc || isPostfixInc || isCompoundAssign || isMutatorCall) {
						writes.add(field)
					} else {
						reads.add(field)
					}
				}

				for (const field of fields) {
					const wasRead = reads.has(field)
					const wasWritten = writes.has(field)
					if (!wasWritten && !wasRead) {
						findings.push({
							name,
							rule: 'unused',
							detail: `state.${field} is never read or written in any action or invariant.`,
						})
					} else if (!wasWritten) {
						findings.push({
							name,
							rule: 'unused',
							detail: `state.${field} is read without any action writing to it.`,
						})
					} else if (!wasRead) {
						findings.push({
							name,
							rule: 'unused',
							detail: `state.${field} is written without any guard or invariant reading it.`,
						})
					}
				}
			}
		}
	}

	return Object.freeze(findings)
}

/**
 * Formats one {@link TLAFinding} as a concise single-line diagnostic string.
 *
 * @param finding - The finding to format.
 * @returns The single-line summary string.
 */
export function describeTLAFinding(finding: TLAFinding): string {
	return `${finding.name} [${finding.rule}]: ${finding.detail}`
}

/**
 * Formats a collection of {@link TLAFinding} entries with optional trace lines for assertions.
 *
 * @param findings - The findings to render.
 * @returns Multi-line formatted diagnostics, or an empty string when no findings exist.
 */
export function renderTLAFindings(findings: readonly TLAFinding[]): string {
	return findings
		.map((finding) => {
			const head = describeTLAFinding(finding)
			if (finding.trace === undefined || finding.trace.length === 0) return head
			return `${head}\n${finding.trace.map((line) => `  ${line}`).join('\n')}`
		})
		.join('\n')
}
