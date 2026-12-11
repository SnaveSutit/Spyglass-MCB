import * as core from '@spyglassmc/core'
import { localeQuote, localize } from '@spyglassmc/locales'
import { poolLiteral, type Vanilla } from './utilityShared.js'

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

export interface BlockSelectorOptionsNode extends core.AstNode {
	type: 'mcfunction:utility_block_selector/options'
	children: core.PairNode<core.LiteralNode, core.AstNode>[]
	innerRange?: core.Range
}

export const SelectorKeys = [
	'limit',
	'distance',
	'bounds',
	'sort',
	'x',
	'y',
	'z',
	'dx',
	'dy',
	'dz',
	'type',
	'block_states',
	'collide',
]
export const Sorts = ['nearest', 'furthest', 'random', 'arbitrary']
const KeyStops = ['=', ',', ']', ...core.Whitespaces]
const ValueStops = [',', ']', ...core.Whitespaces]

/** `[property=value,…]` */
const blockStates: core.Parser = core.record<core.StringNode, core.StringNode>({
	start: '[',
	pair: {
		key: core.string({ ...core.BrigadierStringOptions, colorTokenType: 'property' }),
		sep: '=',
		value: core.brigadierString,
		end: ',',
		trailingEnd: true,
	},
	end: ']',
})

/**
 * Utility's `@b[…]` block selector, or a vanilla entity selector if the input doesn't start with `@b`.
 * `@b` can't be used for entities, so `entities` turns the vanilla fallback off.
 */
export function blockSelector(vanilla: Vanilla, single: boolean, entities = true): core.Parser {
	const entity = entities
		? vanilla('minecraft:entity', { single_result: single, players_only: false })
		: undefined
	const value = (key: string): core.Parser => {
		switch (key) {
			case 'limit':
				return vanilla('minecraft:integer', { min: 1 })
			case 'distance':
			case 'bounds':
				return vanilla('minecraft:float_range')
			case 'sort':
				return poolLiteral(Sorts, { stops: ValueStops })
			case 'type':
				return typeValue(vanilla)
			case 'block_states':
				return blockStates
			case 'collide':
				return vanilla('minecraft:bool')
			default:
				return vanilla('minecraft:double')
		}
	}
	const keyParser = poolLiteral(SelectorKeys, { stops: KeyStops })

	return (src, ctx) => {
		if (src.peek(2) !== '@b') {
			return entity ? entity(src, ctx) : core.Failure
		}
		const ans: core.SequenceNode = {
			type: 'mcfunction:utility_block_selector',
			range: core.Range.create(src),
			children: [],
		}
		src.skip(2)
		if (src.peek() === '[') {
			ans.children.push(parseOptions(src, ctx, keyParser, value))
		}
		ans.range.end = src.cursor
		return ans
	}
}

function typeValue(vanilla: Vanilla): core.Parser {
	const block = vanilla('minecraft:block_predicate')
	return (src, ctx) => {
		const start = src.cursor
		src.trySkip('!')
		const node = block(src, ctx)
		if (node !== core.Failure && src.cursor > start) {
			node.range = core.Range.create(start, src)
		}
		return node
	}
}

/** The `[key=value,…]` of a block selector, shaped like a record so it completes like one. */
function parseOptions(
	src: core.Source,
	ctx: core.ParserContext,
	keyParser: core.InfallibleParser<core.LiteralNode>,
	value: (key: string) => core.Parser,
): BlockSelectorOptionsNode {
	const ans: BlockSelectorOptionsNode = {
		type: 'mcfunction:utility_block_selector/options',
		range: core.Range.create(src),
		children: [],
	}
	src.skip()
	ans.innerRange = core.Range.create(src)
	const seen = new Set<string>()
	src.skipWhitespace()
	while (src.canReadInLine() && src.peek() !== ']') {
		const pair: Mutable<core.PairNode<core.LiteralNode, core.AstNode>> = {
			type: 'pair',
			range: core.Range.create(src),
		}
		ans.children.push(pair as BlockSelectorOptionsNode['children'][number])
		const key = keyParser(src, ctx)
		pair.key = key
		pair.children = [key]
		if (seen.has(key.value)) {
			ctx.err.report(localize('duplicate-key', localeQuote(key.value)), key.range)
		}
		seen.add(key.value)
		src.skipWhitespace()
		const sepStart = src.cursor
		if (!src.trySkip('=')) {
			ctx.err.report(localize('expected', localeQuote('=')), core.Range.create(src, src.cursor))
			pair.range.end = src.cursor
			break
		}
		pair.sep = core.Range.create(sepStart, src)
		src.skipWhitespace()
		const node = value(key.value)(src, ctx)
		if (node !== core.Failure) {
			pair.value = node as core.AstNode
			pair.children = [key, node as core.AstNode]
		}
		src.skipWhitespace()
		const endStart = src.cursor
		const comma = src.trySkip(',')
		if (comma) {
			pair.end = core.Range.create(endStart, src)
		}
		pair.range.end = src.cursor
		if (!comma) {
			break
		}
		src.skipWhitespace()
	}
	ans.innerRange.end = src.cursor
	if (!src.trySkip(']')) {
		ctx.err.report(localize('expected', localeQuote(']')), core.Range.create(src, src.cursor))
	}
	ans.range.end = src.cursor
	return ans
}
