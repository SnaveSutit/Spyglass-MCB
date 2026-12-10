/*
 * Finds Utility's placeholders (`%(key)`, `%{math}`, `%@sel[args](key)`, `%@sel{math}`) in text.
 * Ported from `PlaceholderSuggestions.scan`; offsets are into the scanned text.
 */

export const SelectorLetters = 'apsern'

const Closers: Record<string, string> = { '(': ')', '[': ']', '{': '}' }

export type PlaceholderProblem =
	/** The text ends before the placeholder is closed. `expected` is the closer that is missing. */
	| { type: 'unclosed'; offset: number; expected: string }
	/** A closer that doesn't match the opener it follows. */
	| { type: 'mismatch'; offset: number; expected: string }
	| { type: 'selector-letter'; offset: number }
	/** `%@` that isn't followed by `(` or `{` after the selector. */
	| { type: 'selector-incomplete'; offset: number }

export interface PlaceholderSpan {
	start: number
	/** Exclusive. Runs to the end of the text if the placeholder is unclosed. */
	end: number
	kind: 'key' | 'math'
	/** The `@x[...]` part, without the `%`. */
	selector?: { start: number; end: number }
	/** What is between the `(`/`{` and its closer. */
	body: { start: number; end: number }
	problem?: PlaceholderProblem
}

type Balanced = { end: number } | {
	problem: 'unclosed' | 'mismatch'
	offset: number
	expected: string
}

/**
 * Finds the closer matching the opener at `open`, skipping brackets inside quotes.
 */
export function balancedEnd(text: string, open: number): Balanced {
	const stack: string[] = []
	let quote: string | undefined
	for (let i = open; i < text.length; i++) {
		const c = text[i]
		if (quote) {
			if (c === '\\') {
				i++
			} else if (c === quote) {
				quote = undefined
			}
		} else if (c === '"' || c === "'") {
			quote = c
		} else if (c in Closers) {
			stack.push(Closers[c])
		} else if (c === ')' || c === ']' || c === '}') {
			if (stack.pop() !== c) {
				return { problem: 'mismatch', offset: i, expected: c }
			}
			if (stack.length === 0) {
				return { end: i + 1 }
			}
		}
	}
	return { problem: 'unclosed', offset: text.length, expected: stack.at(-1) ?? ')' }
}

function readSelector(text: string, start: number): PlaceholderSpan {
	const span: PlaceholderSpan = {
		start,
		end: text.length,
		kind: 'key',
		body: { start: text.length, end: text.length },
	}
	let pos = start + 2
	if (pos >= text.length) {
		span.problem = { type: 'selector-incomplete', offset: text.length }
		return span
	}
	if (!SelectorLetters.includes(text[pos])) {
		span.problem = { type: 'selector-letter', offset: pos }
	}
	pos++
	if (text[pos] === '[') {
		const close = balancedEnd(text, pos)
		if ('problem' in close) {
			span.problem ??= { type: close.problem, offset: close.offset, expected: close.expected }
			return span
		}
		pos = close.end
	}
	span.selector = { start: start + 1, end: pos }
	span.end = pos
	if (text[pos] !== '(' && text[pos] !== '{') {
		span.problem ??= { type: 'selector-incomplete', offset: pos }
		return span
	}
	return readBody(text, span, pos)
}

function readBody(text: string, span: PlaceholderSpan, open: number): PlaceholderSpan {
	span.kind = text[open] === '(' ? 'key' : 'math'
	const close = balancedEnd(text, open)
	if ('problem' in close) {
		span.problem ??= { type: close.problem, offset: close.offset, expected: close.expected }
		span.body = { start: open + 1, end: text.length }
		span.end = text.length
		return span
	}
	span.body = { start: open + 1, end: close.end - 1 }
	span.end = close.end
	return span
}

/**
 * The placeholders in `text[from..]`, outermost only: ones nested in a body are inside its span.
 * A `%` followed by anything but `(`, `{` or `@` is plain text, as is one that belongs to mc-build's
 * `<%`.
 */
export function scanPlaceholders(text: string, from = 0): PlaceholderSpan[] {
	const spans: PlaceholderSpan[] = []
	for (let i = from; i < text.length; i++) {
		if (text[i] !== '%' || text[i - 1] === '<') {
			continue
		}
		const kind = text[i + 1]
		let span: PlaceholderSpan
		if (kind === '@') {
			span = readSelector(text, i)
		} else if (kind === '(' || kind === '{') {
			span = readBody(text, { start: i, end: i, kind: 'key', body: { start: i, end: i } }, i + 1)
		} else {
			continue
		}
		spans.push(span)
		i = Math.max(span.end, i + 1) - 1
	}
	return spans
}

/** The offsets of the top-level commas in `text[from..to]`, outside brackets, quotes and placeholders. */
export function topLevelCommas(text: string, from: number, to: number): number[] {
	const commas: number[] = []
	let depth = 0
	let quote: string | undefined
	for (let i = from; i < to; i++) {
		const c = text[i]
		if (quote) {
			if (c === '\\') {
				i++
			} else if (c === quote) {
				quote = undefined
			}
		} else if (c === '"' || c === "'") {
			quote = c
		} else if (c in Closers) {
			depth++
		} else if (c === ')' || c === ']' || c === '}') {
			depth--
		} else if (c === ',' && depth <= 0) {
			commas.push(i)
		}
	}
	return commas
}
