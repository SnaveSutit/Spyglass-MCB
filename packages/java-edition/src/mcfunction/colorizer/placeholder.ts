import * as core from '@spyglassmc/core'
import type { PlaceholderNode, PlaceholderTemplateNode } from '../parser/placeholder.js'

/*
 * Colors for the placeholders of `/%` and `/placeholder`. The colorizer runs for the whole template
 * instead of for each placeholder, since a placeholder can sit inside a string or a word that has a
 * token of its own, and tokens can't overlap.
 */

/** The pieces of `range` that are outside every one of `holes`. */
function carveRange(range: core.Range, holes: readonly core.Range[]): core.Range[] {
	let pieces = [range]
	for (const hole of holes) {
		pieces = pieces.flatMap((piece) => {
			if (hole.end <= piece.start || hole.start >= piece.end) {
				return [piece]
			}
			return [
				...(piece.start < hole.start ? [core.Range.create(piece.start, hole.start)] : []),
				...(hole.end < piece.end ? [core.Range.create(hole.end, piece.end)] : []),
			]
		})
	}
	return pieces
}

/** `tokens` without the parts that are in `holes`. */
export function carveTokens(
	tokens: readonly core.ColorToken[],
	holes: readonly core.Range[],
): core.ColorToken[] {
	return tokens.flatMap((token) =>
		carveRange(token.range, holes).map((range) => ({ ...token, range }))
	)
}

const MathToken =
	/(?<number>\d+(?:\.\d+)?|\.\d+)|(?<function>(?:sqrt|abs|sin|cos|tan|min|max|clamp)(?=\s*\())|(?<keyword>\br[fc]?(?=\s*=))|\((?<property>[A-Za-z_][^()]*)\)|(?<operator>[-+*/%^|,=])/g

function mathTokens(text: string, offset: number): core.ColorToken[] {
	const tokens: core.ColorToken[] = []
	for (const match of text.matchAll(MathToken)) {
		const [type, value] = Object.entries(match.groups ?? {}).find(([, v]) => v !== undefined)
			?? []
		if (!type || value === undefined) {
			continue
		}
		const start = offset + match.index + (type === 'property' ? match[0].indexOf(value) : 0)
		tokens.push(core.ColorToken.create(
			core.Range.create(start, start + value.length),
			type as core.ColorTokenType,
		))
	}
	return tokens
}

const Repeat = /^repeat\{([^]*)\}(\s*):(\s*)("[^]*")$/

/** `repeat{count}:"text"`: the keyword, its braces and colon, a plain count and the text. */
function repeatTokens(text: string, offset: number): core.ColorToken[] | undefined {
	const match = Repeat.exec(text)
	if (!match) {
		return undefined
	}
	const [, count, beforeColon, afterColon, quoted] = match
	const at = (from: number, length: number, type: core.ColorTokenType) =>
		core.ColorToken.create(core.Range.create(offset + from, offset + from + length), type)
	const closeAt = 'repeat{'.length + count.length
	const colonAt = closeAt + 1 + beforeColon.length
	return [
		at(0, 'repeat'.length, 'keyword'),
		at('repeat'.length, 1, 'operator'),
		...(/^\s*\d+\s*$/.test(count) ? [at('repeat{'.length, count.length, 'number' as const)] : []),
		at(closeAt, 1, 'operator'),
		at(colonAt, 1, 'operator'),
		at(colonAt + 1 + afterColon.length, quoted.length, 'string'),
	]
}

/** The tokens of the delimiters and body of `node`, and of the placeholders in it. */
function placeholderTokens(node: PlaceholderNode, text: string): core.ColorToken[] {
	const { start, end } = node.range
	const operator = (from: number, to: number) =>
		core.ColorToken.create(core.Range.create(from, to), 'operator')
	const tokens: core.ColorToken[] = []
	const open = node.selector ? start + 1 + node.selector.length : start + 1
	tokens.push(operator(start, open + (node.selector ? 0 : 1)))
	if (node.selector) {
		tokens.push(operator(open, open + 1))
	}
	if (/[)}]/.test(text[end - 1] ?? '') && node.bodyRange.end < end) {
		tokens.push(operator(end - 1, end))
	}
	const body = node.bodyRange
	const nested = node.children.filter((c): c is PlaceholderNode =>
		c.type === 'mcfunction:utility_placeholder'
	)
	const bodyText = text.slice(body.start, body.end)
	const own = node.kind === 'key'
		? repeatTokens(bodyText, body.start) ?? [core.ColorToken.create(body, 'property')]
		: mathTokens(bodyText, body.start)
	return [
		...tokens,
		...carveTokens(own, nested.map((child) => child.range)),
		...nested.flatMap((child) => placeholderTokens(child, text)),
	]
}

function collectPlaceholders(node: core.AstNode, into: PlaceholderNode[] = []): PlaceholderNode[] {
	if (node.type === 'mcfunction:utility_placeholder') {
		into.push(node as PlaceholderNode)
		return into
	}
	node.children?.forEach((child) => collectPlaceholders(child, into))
	return into
}

export const placeholderTemplate: core.Colorizer<PlaceholderTemplateNode> = (node, ctx) => {
	const command = node.children[0] as unknown as core.AstNode | undefined
	const commandTokens = command ? core.colorizer.fallback(command, ctx) : []
	const placeholders = command ? collectPlaceholders(command) : []
	if (placeholders.length === 0) {
		return commandTokens
	}
	const text = ctx.doc.getText()
	const ranges = placeholders.map((p) => p.range)
	const inside = (token: core.ColorToken) =>
		ranges.some((r) => token.range.start >= r.start && token.range.end <= r.end)
	const inner = commandTokens.filter(inside)
	const outer = carveTokens(commandTokens.filter((t) => !inside(t)), ranges)
	const coarse = carveTokens(
		placeholders.flatMap((p) => placeholderTokens(p, text)),
		inner.map((t) => t.range),
	)
	return [...outer, ...coarse, ...inner].sort((a, b) => a.range.start - b.range.start)
}
