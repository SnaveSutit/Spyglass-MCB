import * as core from '@spyglassmc/core'
import { localeQuote, localize } from '@spyglassmc/locales'

/** Gets the parser for a vanilla argument type by delegating to the unmodified vanilla getter. */
export type Vanilla = (type: string, properties?: Record<string, unknown>) => core.Parser

export const floatPattern = /^-?(?:\d+\.?\d*|\.\d+)$/

export interface PoolOptions {
	/** Spellings that are accepted but not suggested. */
	aliases?: string[]
	ignoreCase?: boolean
	/** Accept an empty value, e.g. a unit that may be left off. */
	allowEmpty?: boolean
	/** What ends the word. Whitespace by default. */
	stops?: readonly string[]
}

/** A word that has to be one of `pool` (suggested by completion) or `options.aliases`. */
export function poolLiteral(
	pool: string[],
	options: PoolOptions = {},
): core.InfallibleParser<core.LiteralNode> {
	const normalize = (value: string) => options.ignoreCase ? value.toLowerCase() : value
	const accepted = new Set([...pool, ...(options.aliases ?? [])].map(normalize))
	const stops = options.stops ?? core.Whitespaces
	return (src, ctx) => {
		const ans: core.LiteralNode = {
			type: 'literal',
			range: core.Range.create(src),
			options: { pool },
			value: src.readUntil(...stops),
		}
		ans.range.end = src.cursor
		if (!(options.allowEmpty && ans.value === '') && !accepted.has(normalize(ans.value))) {
			ctx.err.report(localize('expected', pool), ans.range)
		}
		return ans
	}
}

export function notLessThan(node: core.FloatNode | core.IntegerNode, minimum: number): boolean {
	return Number(node.value) >= minimum
}

interface RangeOptions<T extends core.AstNode> {
	item: core.Parser<T>
	isItem: (node: core.AstNode) => node is T
	/** Whether `..5` and `5..` are fine. */
	openEnded: boolean
	validate?: (values: T[], range: core.Range, ctx: core.ParserContext) => void
}

/** `a`, `a..b`, and optionally `a..` and `..b`, where each side is parsed by `item`. */
export function rangeOf<T extends core.AstNode>(
	type: string,
	options: RangeOptions<T>,
): core.Parser<core.SequenceNode> {
	const sep = core.failOnEmpty(core.literal({ pool: ['..'], colorTokenType: 'keyword' }))
	const low = core.failOnEmpty(options.item)
	const high = core.failOnEmpty(options.item)
	const forms: core.Parser<core.SequenceUtil<core.AstNode>>[] = [
		core.sequence([low]),
		core.sequence([low, sep, high]),
	]
	if (options.openEnded) {
		forms.push(core.sequence([low, sep]), core.sequence([sep, high]))
	}
	return core.map<core.SequenceUtil<core.AstNode>, core.SequenceNode>(
		core.any(forms),
		(res, _src, ctx) => {
			const ans: core.SequenceNode = { type, range: res.range, children: res.children }
			options.validate?.(res.children.filter(options.isItem), res.range, ctx)
			return ans
		},
	)
}

/** `%{text component}%`, which Utility resolves when the command runs. */
function textPlaceholder(vanilla: Vanilla): core.InfallibleParser<core.SequenceNode> {
	const component = vanilla('minecraft:component')
	return (src, ctx) => {
		const ans: core.SequenceNode = {
			type: 'mcfunction:utility_text_placeholder',
			range: core.Range.create(src),
			children: [],
		}
		src.skip()
		const text = component(src, ctx)
		if (text !== core.Failure) {
			ans.children.push(text as core.AstNode)
		}
		if (!src.trySkip('%')) {
			ctx.err.report(localize('expected', localeQuote('%')), core.Range.create(src, src.cursor))
		}
		ans.range.end = src.cursor
		return ans
	}
}

/** Lets `parser` be replaced by a `%{text component}%`. */
export function withTextPlaceholder(parser: core.Parser, vanilla: Vanilla): core.Parser {
	const placeholder = textPlaceholder(vanilla)
	return (src, ctx) => src.peek() === '%' ? placeholder(src, ctx) : parser(src, ctx)
}

interface PlaceholderSpan {
	axis: number
	/** Offsets in the original text. */
	range: core.Range
	node: core.SequenceNode
}

/**
 * Lets any of the `dimension` coordinates of the vector `parser` reads be a `%{text component}%`.
 * Each placeholder is swapped for `0` in a copy of the text that maps back to the original, so
 * `parser` is run unchanged.
 */
export function withVectorPlaceholders(
	parser: core.Parser,
	dimension: number,
	vanilla: Vanilla,
): core.Parser {
	const placeholder = textPlaceholder(vanilla)
	return (src, ctx) => {
		const lineEnd = src.string.indexOf('\n', src.innerCursor)
		const line = src.string.slice(src.innerCursor, lineEnd === -1 ? undefined : lineEnd)
		if (src.indexMap.length > 0 || !line.includes('%')) {
			return parser(src, ctx)
		}
		const spans: PlaceholderSpan[] = []
		const probe = src.clone()
		for (let axis = 0; axis < dimension; axis++) {
			if (axis > 0 && !probe.trySkip(' ')) {
				break
			}
			// A placeholder can follow `~` or `^`, like a number would.
			if (probe.peek() === '~' || probe.peek() === '^') {
				probe.skip()
			}
			if (probe.peek() === '%') {
				const start = probe.cursor
				const node = placeholder(probe, ctx)
				spans.push({ axis, range: core.Range.create(start, probe.cursor), node })
			} else {
				while (probe.canReadInLine() && probe.peek() !== ' ') {
					probe.skip()
				}
			}
		}
		if (spans.length === 0) {
			return parser(src, ctx)
		}

		let text = ''
		let from = 0
		const indexMap: core.IndexMap = []
		for (const { range } of spans) {
			text += src.string.slice(from, range.start)
			indexMap.push({
				inner: core.Range.create(text.length, text.length + 1),
				outer: range,
			})
			text += '0'
			from = range.end
		}
		text += src.string.slice(from)

		const substituted = new core.Source(text, indexMap)
		substituted.cursor = src.cursor
		const ans = parser(substituted, ctx)
		src.cursor = substituted.cursor
		if (ans !== core.Failure && 'children' in ans && Array.isArray(ans.children)) {
			for (const { axis, node } of spans) {
				ans.children[axis] = node
			}
		}
		return ans
	}
}

/** The index of the first `,` that isn't inside brackets, braces or quotes, or the text's end. */
function topLevelComma(text: string, from: number): number {
	let depth = 0
	let quote: string | undefined
	for (let i = from; i < text.length; i++) {
		const c = text[i]
		if (quote) {
			if (c === '\\') {
				i++
			} else if (c === quote) {
				quote = undefined
			}
		} else if (c === '"' || c === "'") {
			quote = c
		} else if (c === '[' || c === '{') {
			depth++
		} else if (c === ']' || c === '}') {
			depth--
		} else if (c === ',' && depth <= 0) {
			return i
		}
	}
	return text.length
}

/** Makes `parser` stop at the next `,` that doesn't belong to a `[…]`, `{…}` or string. */
export function stopBeforeTopLevelComma<N extends core.Returnable>(
	parser: core.Parser<N>,
): core.Parser<N> {
	return (src, ctx) => {
		const inner = src.clone()
		inner.string = inner.string.slice(0, topLevelComma(inner.string, inner.innerCursor))
		const ans = parser(inner, ctx)
		src.cursor = inner.cursor
		return ans
	}
}
