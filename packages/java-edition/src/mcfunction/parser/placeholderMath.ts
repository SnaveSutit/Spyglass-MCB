import type { PlaceholderSpan } from './placeholderScan.js'
import { scanPlaceholders, topLevelCommas } from './placeholderScan.js'

/*
 * Checks the syntax of a `%{math}` body: operators `+ - * / % ^`, parentheses, `|x|`, the
 * functions below, `(key)` values, nested placeholders and a rounding option per part.
 */

export const MathFunctions = ['sqrt', 'abs', 'sin', 'cos', 'tan', 'min', 'max', 'clamp']

/** Functions that take several arguments instead of one expression. */
const ListFunctions = ['min', 'max', 'clamp']

export const RoundingOptions = ['r', 'rf', 'rc']

export type MathIssueKind =
	| 'expected-operand'
	| 'unexpected'
	| 'unknown-function'
	| 'unclosed'
	| 'rounding-step'
	/** A `(key)` value; `text` is the key. */
	| 'key'

export interface MathIssue {
	kind: MathIssueKind
	/** Offsets into the text given to {@link checkMath}. */
	start: number
	end: number
	text: string
}

const Rounding = /\s+(rf|rc|r)\s*=\s*(\S*)\s*$/
const NumberStart = /^(?:\d+(?:\.(?!\.)\d*)?|\.(?!\.)\d+)/
const Word = /^[A-Za-z_][A-Za-z0-9_.-]*/

class MathParser {
	issue: MathIssue | undefined
	pos: number
	private readonly nested: PlaceholderSpan[]

	constructor(
		private readonly text: string,
		from: number,
		private readonly to: number,
		private readonly keys: MathIssue[],
	) {
		this.pos = from
		this.nested = scanPlaceholders(text.slice(0, to), from)
	}

	private fail(kind: MathIssueKind, start: number, end: number, text = '') {
		this.issue ??= { kind, start, end, text }
	}

	private skipSpace() {
		while (this.pos < this.to && /\s/.test(this.text[this.pos])) {
			this.pos++
		}
	}

	private peek(): string | undefined {
		this.skipSpace()
		return this.pos < this.to ? this.text[this.pos] : undefined
	}

	/** Whole part: an expression that has to reach the end. */
	parse() {
		this.expr()
		if (!this.issue && this.peek() !== undefined) {
			this.fail('unexpected', this.pos, this.pos + 1, this.text[this.pos])
		}
	}

	private expr() {
		this.term()
		for (let op = this.peek(); !this.issue && (op === '+' || op === '-'); op = this.peek()) {
			this.pos++
			this.term()
		}
	}

	private term() {
		this.unary()
		for (
			let op = this.peek();
			!this.issue && (op === '*' || op === '/' || op === '%');
			op = this.peek()
		) {
			this.pos++
			this.unary()
		}
	}

	private unary() {
		const c = this.peek()
		if (c === '-' || c === '+') {
			this.pos++
			this.unary()
			return
		}
		this.atom()
		if (!this.issue && this.peek() === '^') {
			this.pos++
			this.unary()
		}
	}

	private atom() {
		const c = this.peek()
		const start = this.pos
		if (c === undefined) {
			return this.fail('expected-operand', this.to, this.to)
		}
		const placeholder = this.nested.find((span) => span.start === start)
		if (placeholder) {
			this.pos = placeholder.end
			return
		}
		const rest = this.text.slice(start, this.to)
		const number = NumberStart.exec(rest)
		if (number) {
			this.pos += number[0].length
			return
		}
		if (c === '|') {
			this.pos++
			this.expr()
			if (!this.issue && this.peek() !== '|') {
				return this.fail('unclosed', this.pos, this.pos, '|')
			}
			this.pos++
			return
		}
		if (c === '(') {
			return this.parenthesized()
		}
		const word = Word.exec(rest)
		if (word) {
			return this.call(word[0], start)
		}
		this.fail(this.isOperator(c) ? 'expected-operand' : 'unexpected', start, start + 1, c)
	}

	private isOperator(c: string) {
		return '+-*/%^,)'.includes(c)
	}

	private call(name: string, start: number) {
		this.pos += name.length
		if (!MathFunctions.includes(name) || this.peek() !== '(') {
			return this.fail('unknown-function', start, this.pos, name)
		}
		if (ListFunctions.includes(name)) {
			return this.arguments(name === 'clamp')
		}
		this.parenthesized()
	}

	/**
	 * `(a, b, …)` for `min` and `max`. `clamp` takes a value and a `lower..upper` range, with
	 * either bound optional, in either order, separated by `,` or `=`.
	 */
	private arguments(clamp: boolean) {
		this.pos++
		let count = 0
		let ranges = 0
		do {
			if (count++ > 0) {
				this.pos++
			}
			if (this.peek() !== '.' || !this.text.startsWith('..', this.pos)) {
				this.expr()
			}
			if (!this.issue && clamp && this.text.startsWith('..', this.pos)) {
				ranges++
				this.pos += 2
				if (![',', '=', ')'].includes(this.peek() ?? '')) {
					this.expr()
				}
			}
		} while (!this.issue && (this.peek() === ',' || (clamp && this.peek() === '=')))
		if (this.issue) {
			return
		}
		if (this.peek() !== ')') {
			return this.fail('unclosed', this.pos, this.pos, ')')
		}
		if (clamp && (count !== 2 || ranges !== 1)) {
			return this.fail('unexpected', this.pos, this.pos + 1, ')')
		}
		this.pos++
	}

	/** `(expr)`, or `(key)` when it starts like a word, which can be followed by an axis. */
	private parenthesized() {
		const open = this.pos
		this.pos++
		const content = this.text.slice(this.pos, this.to)
		if (
			/^\s*[A-Za-z_]/.test(content)
			&& !MathFunctions.some((f) => content.trimStart().startsWith(f + '('))
		) {
			const close = this.matchingParen(open)
			if (close < 0) {
				return this.fail('unclosed', this.to, this.to, ')')
			}
			this.keys.push({
				kind: 'key',
				start: open + 1,
				end: close,
				text: this.text.slice(open + 1, close).trim(),
			})
			this.pos = close + 1
			if (/^[xyz]/.test(this.text.slice(this.pos, this.to))) {
				this.pos++
			}
			return
		}
		this.expr()
		if (!this.issue && this.peek() !== ')') {
			return this.fail('unclosed', this.pos, this.pos, ')')
		}
		this.pos++
	}

	private matchingParen(open: number): number {
		let depth = 0
		for (let i = open; i < this.to; i++) {
			if (this.text[i] === '(') {
				depth++
			} else if (this.text[i] === ')' && --depth === 0) {
				return i
			}
		}
		return -1
	}
}

const LookupPart = /^\s*(\(block_id\))?\s*([xyz])/

/**
 * The offsets of `%@sel{(block_id) x1, y-1, z2}`, which looks up the block there instead of doing
 * math: each part is an axis and an optional offset expression, and `(block_id)` has to come
 * before the first. `undefined` if the body isn't one, which makes it math.
 */
export function blockLookup(text: string, from: number, to: number): Range[] | undefined {
	const offsets: Range[] = []
	let seen = false
	let partStart = from
	for (const partEnd of [...topLevelCommas(text, from, to), to]) {
		const match = LookupPart.exec(text.slice(partStart, partEnd))
		if (text.slice(partStart, partEnd).trim() !== '') {
			seen ||= !!match?.[1]
			if (!match || !seen) {
				return undefined
			}
			offsets.push({ start: partStart + match[0].length, end: partEnd })
		}
		partStart = partEnd + 1
	}
	return seen ? offsets : undefined
}

interface Range {
	start: number
	end: number
}

/**
 * Checks `text[from..to]`, the body of a `%{…}`. Comma-separated parts are separate expressions.
 * At most one issue is returned per part, but every `(key)` value is, as an issue of kind `key`
 * for the caller to validate.
 */
export function checkMath(
	text: string,
	from: number,
	to: number,
	selector = false,
): MathIssue[] {
	const issues: MathIssue[] = []
	const lookup = selector ? blockLookup(text, from, to) : undefined
	if (lookup) {
		for (const offset of lookup.filter((o) => text.slice(o.start, o.end).trim() !== '')) {
			const parser = new MathParser(text, offset.start, offset.end, issues)
			parser.parse()
			if (parser.issue) {
				issues.push(parser.issue)
			}
		}
		return issues
	}
	const commas = topLevelCommas(text, from, to)
	let partStart = from
	for (const partEnd of [...commas, to]) {
		let end = partEnd
		const rounding = Rounding.exec(text.slice(partStart, partEnd))
		if (rounding) {
			end = partStart + rounding.index
			const step = rounding[2]
			if (!/^[-+]?\d+(?:\.\d+)?$/.test(step) || parseFloat(step) <= 0) {
				issues.push({
					kind: 'rounding-step',
					start: partEnd - rounding[0].length + rounding[0].indexOf(rounding[1]),
					end: partEnd,
					text: step,
				})
			}
		}
		const parser = new MathParser(text, partStart, end, issues)
		parser.parse()
		if (parser.issue) {
			issues.push(parser.issue)
		}
		partStart = partEnd + 1
	}
	return issues
}
