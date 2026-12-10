import * as core from '@spyglassmc/core'
import * as mcf from '@spyglassmc/mcfunction'
import { CursorAnchors } from '../parser/placeholderArgs.js'
import type { VariableScope } from '../parser/placeholderKeys.js'
import {
	KeyCompletions,
	SelectorKeyCompletions,
	variableCategory,
} from '../parser/placeholderKeys.js'
import { MathFunctions, RoundingOptions } from '../parser/placeholderMath.js'
import type { PlaceholderSpan } from '../parser/placeholderScan.js'
import { balancedEnd, scanPlaceholders, SelectorLetters } from '../parser/placeholderScan.js'

export interface PlaceholderItem {
	label: string
	/** What replaces the text from {@link PlaceholderCompletion.from}; the label by default. */
	insertText?: string
	kind: 'keyword' | 'function' | 'enum' | 'property'
}

export interface PlaceholderCompletion {
	/** Where the replaced text starts, in the text that was given. */
	from: number
	items: PlaceholderItem[]
	/** Complete a symbol of this vanilla argument type instead. */
	argument?: 'score_holder' | 'objective'
	/** Complete the options of the entity selector that starts here and runs to the cursor. */
	selector?: boolean
	/** Complete the names of variables of this scope and type instead. */
	variable?: { scope: VariableScope; valueType: string }
}

const keyItem = (key: string): PlaceholderItem => ({
	label: key,
	insertText: /[:.={]$/.test(key) ? key : key + ')',
	kind: /[:.={]$/.test(key) ? 'keyword' : 'property',
})

function words(
	values: readonly string[],
	kind: PlaceholderItem['kind'] = 'enum',
): PlaceholderItem[] {
	return values.map((label) => ({ label, kind }))
}

/** The `{…}` groups of a key's arguments that are still open at the end of `body`, as their index and partial text. */
function openGroup(body: string, from: number): { index: number; start: number } | undefined {
	let index = 0
	let pos = from
	while (pos < body.length) {
		while (pos < body.length && /[\s,]/.test(body[pos])) {
			pos++
		}
		if (body[pos] !== '{') {
			return undefined
		}
		const close = balancedEnd(body, pos)
		if ('problem' in close) {
			return { index, start: pos + 1 }
		}
		index++
		pos = close.end
	}
	return undefined
}

function keyArgument(body: string): PlaceholderCompletion | undefined {
	const prefix = ['score:', 'scoreboard_list:', 'cursor_x', 'cursor_y'].find((p) =>
		body.startsWith(p)
	)
	if (!prefix) {
		return undefined
	}
	const group = openGroup(body, prefix.length)
	if (!group) {
		return undefined
	}
	const { index, start } = group
	const typed = body.slice(start)
	const matching = (values: readonly string[]) => words(values.filter((v) => v.startsWith(typed)))
	switch (prefix) {
		case 'score:':
			return { from: start, items: [], argument: index === 0 ? 'score_holder' : 'objective' }
		case 'scoreboard_list:':
			return index === 0
				? { from: start, items: matching(['name', 'score']) }
				: index === 1
				? { from: start, items: [], argument: 'objective' }
				: undefined
		default:
			return { from: start, items: matching(CursorAnchors) }
	}
}

const VariableName = /^(?:(global|entity)\.)?(float|int|bool|string)\.([\w+-]*)$/

function completeKey(body: string, selector: boolean): PlaceholderCompletion {
	const variable = VariableName.exec(body)
	if (variable) {
		return {
			from: body.length - variable[3].length,
			items: [],
			variable: {
				scope: (variable[1] as VariableScope | undefined) ?? 'entity',
				valueType: variable[2],
			},
		}
	}
	const argument = keyArgument(body)
	if (argument) {
		return argument
	}
	const keys = selector ? SelectorKeyCompletions : KeyCompletions
	return {
		from: 0,
		items: [...new Set(keys)].filter((key) => key.startsWith(body)).map(keyItem),
	}
}

function completeMath(body: string): PlaceholderCompletion {
	const key = /\(([A-Za-z_][\w.:-]*)$/.exec(body)
	if (key) {
		return {
			from: key.index + 1,
			items: [...new Set(KeyCompletions)].filter((k) => k.startsWith(key[1])).map(keyItem),
		}
	}
	const word = /[A-Za-z_]*$/.exec(body)![0]
	const before = body.slice(0, body.length - word.length)
	const rounding = /\s$/.test(before) && /[\d)]$/.test(before.trimEnd())
	return {
		from: body.length - word.length,
		items: [
			...MathFunctions.map((f): PlaceholderItem => ({
				label: f,
				insertText: f + '(',
				kind: 'function',
			})),
			...(rounding
				? RoundingOptions.map((r): PlaceholderItem => ({
					label: r,
					insertText: r + '=',
					kind: 'keyword',
				}))
				: []),
		].filter((item) => item.label.startsWith(word)),
	}
}

function inSpan(prefix: string, span: PlaceholderSpan): PlaceholderCompletion | undefined {
	if (span.selector === undefined && span.problem?.type === 'selector-incomplete') {
		const letters = prefix.length - span.start - 2
		return letters <= 0
			? { from: prefix.length, items: words([...SelectorLetters]) }
			: undefined
	}
	if (span.problem?.type === 'selector-incomplete') {
		const selector = prefix.slice(span.selector!.start)
		return {
			from: prefix.length,
			items: words(selector.includes('[') ? ['(', '{'] : ['[', '(', '{'], 'keyword'),
		}
	}
	if (span.problem?.type === 'unclosed' && /^%@[apsern]\[/.test(prefix.slice(span.start))) {
		const nested = scanPlaceholders(prefix, span.start + 4).at(-1)
		if (nested && nested.end === prefix.length && nested.problem) {
			const inner = completeAt(prefix.slice(nested.start))
			return inner && { ...inner, from: inner.from + nested.start }
		}
		return { from: span.start + 1, items: [], selector: true }
	}
	if (span.problem?.type !== 'unclosed' || span.body.start > prefix.length) {
		return undefined
	}
	const body = prefix.slice(span.body.start)
	const nested = scanPlaceholders(body).at(-1)
	if (nested && nested.end === body.length && nested.problem) {
		const inner = completeAt(body)
		return inner && { ...inner, from: inner.from + span.body.start }
	}
	const shifted = span.kind === 'key' ? completeKey(body, !!span.selector) : completeMath(body)
	return { ...shifted, from: shifted.from + span.body.start }
}

/**
 * What can be typed at the end of `prefix`, the template text before the cursor, if that is inside
 * a placeholder.
 */
export function completeAt(prefix: string): PlaceholderCompletion | undefined {
	const last = scanPlaceholders(prefix).at(-1)
	if (last && last.end === prefix.length && last.problem) {
		return inSpan(prefix, last)
	}
	if (prefix.endsWith('%') && !prefix.endsWith('<%') && !last?.problem) {
		return {
			from: prefix.length,
			items: [
				{ label: '(', kind: 'keyword' },
				{ label: '{', kind: 'keyword' },
				{ label: '@', kind: 'keyword' },
			],
		}
	}
	return undefined
}

const Kinds: Record<PlaceholderItem['kind'], core.CompletionKind> = {
	keyword: core.CompletionKind.Keyword,
	function: core.CompletionKind.Function,
	enum: core.CompletionKind.EnumMember,
	property: core.CompletionKind.Property,
}

/** The completer of the template argument: placeholders where the cursor is in one, else the command around them. */
export function placeholderTemplateCompleter(
	tree: mcf.RootTreeNode,
	getMockNodes: mcf.completer.MockNodesGetter,
	argument: mcf.ArgumentParserGetter,
): core.Completer<core.AstNode> {
	const selector = argument({
		type: 'argument',
		argument: { type: 'minecraft:entity', single_result: false, players_only: false },
	} as mcf.ArgumentTreeNode, [])
	const command = mcf.completer.command(tree, getMockNodes)
	return (node, ctx) => {
		const text = ctx.doc.getText()
		const found = completeAt(text.slice(node.range.start, ctx.offset))
		if (!found) {
			const nested = node.children?.[0]
			return nested ? command(nested as mcf.CommandNode, ctx) : []
		}
		const range = core.Range.create(node.range.start + found.from, ctx.offset)
		if (found.selector) {
			const src = new core.Source(text.slice(0, ctx.offset))
			src.innerCursor = range.start
			const parsed = selector?.(
				src,
				{ ...ctx, err: new core.ErrorReporter() } as core.ParserContext,
			)
			if (!parsed || parsed === core.Failure) {
				return []
			}
			core.AstNode.setParents(parsed as core.AstNode)
			return core.completer.dispatch(parsed as core.AstNode, ctx)
		}
		if (found.argument) {
			const type = found.argument === 'objective'
				? 'minecraft:objective'
				: 'minecraft:score_holder'
			const mock = getMockNodes(
				{
					type: 'argument',
					argument: { type, usageType: 'reference' },
				} as mcf.ArgumentTreeNode,
				[],
				{ ...ctx, offset: range.start } as core.CompleterContext,
			)
			return core.Arrayable.toArray(mock).flatMap((n) =>
				core.completer.dispatch(n, { ...ctx, offset: range.start } as core.CompleterContext)
			)
		}
		if (found.variable) {
			const { scope, valueType } = found.variable
			return Object.entries(ctx.symbols.getVisibleSymbols(variableCategory(scope), ctx.doc.uri))
				.filter(([, symbol]) =>
					core.SymbolUtil.isDeclared(symbol)
					&& symbol.subcategory === valueType
				)
				.map(([name]) =>
					core.CompletionItem.create(name, range, {
						kind: core.CompletionKind.Variable,
						replacesRange: true,
					})
				)
		}
		return found.items.map((item) =>
			core.CompletionItem.create(item.label, range, {
				kind: Kinds[item.kind],
				insertText: item.insertText,
				replacesRange: true,
			})
		)
	}
}
