import * as core from '@spyglassmc/core'
import { localeQuote, localize } from '@spyglassmc/locales'
import { UtilityVariableNode } from '../utilityVariable.js'
import { checkKeyFormat } from './placeholderFormats.js'
import { parseVariableKey } from './placeholderKeys.js'
import { balancedEnd } from './placeholderScan.js'
import type { Vanilla } from './utilityShared.js'

/*
 * The arguments some placeholders take, parsed with the same parsers the commands use so scores,
 * objectives and selectors are linked to their symbols.
 */

export const CursorAnchors = [
	'top_left',
	'top',
	'top_right',
	'left',
	'center',
	'right',
	'bottom_left',
	'bottom',
	'bottom_right',
]

interface Group {
	start: number
	end: number
}

export interface ArgsContext {
	text: string
	src: core.Source
	ctx: core.ParserContext
	vanilla: Vanilla
}

/** The `{…}` groups that follow `from`, with optional commas and spaces between. */
function groups(text: string, from: number, to: number): Group[] {
	const found: Group[] = []
	let pos = from
	while (pos < to) {
		while (pos < to && /[\s,]/.test(text[pos])) {
			pos++
		}
		if (text[pos] !== '{') {
			break
		}
		const close = balancedEnd(text.slice(0, to), pos)
		if ('problem' in close) {
			break
		}
		found.push({ start: pos + 1, end: close.end - 1 })
		pos = close.end
	}
	return found
}

function report(
	{ src, ctx }: ArgsContext,
	message: string,
	start: number,
	end: number,
	severity = core.ErrorSeverity.Error,
) {
	const range = core.IndexMap.toOuterRange(src.indexMap, core.Range.create(start, end))
	ctx.err.report(message, range, severity)
}

/** Runs `parser` on `text[start..end]`, reporting anything it leaves unread. */
function parseRegion(
	args: ArgsContext,
	parser: core.Parser,
	start: number,
	end: number,
): core.AstNode | undefined {
	const { text, src, ctx } = args
	const sub = new core.Source(text.slice(0, end), src.indexMap)
	sub.innerCursor = start
	const node = parser(sub, ctx)
	if (node === core.Failure) {
		return undefined
	}
	if (sub.innerCursor < end) {
		report(
			args,
			localize('mcfunction.parser.trailing', localeQuote(text.slice(sub.innerCursor, end))),
			sub.innerCursor,
			end,
		)
	}
	return node as core.AstNode
}

const hasPlaceholder = (text: string, group: Group) =>
	text.slice(group.start, group.end).includes('%')

function scoreHolder(args: ArgsContext, group: Group, out: core.AstNode[]) {
	if (args.text.slice(group.start, group.end).trim() === '' || hasPlaceholder(args.text, group)) {
		return
	}
	const node = parseRegion(
		args,
		args.vanilla('minecraft:score_holder', { usageType: 'reference' }),
		group.start,
		group.end,
	)
	if (node) {
		out.push(node)
	}
}

function objective(args: ArgsContext, group: Group | undefined, out: core.AstNode[]) {
	if (!group || hasPlaceholder(args.text, group)) {
		return
	}
	if (args.text.slice(group.start, group.end).trim() === '') {
		report(args, localize('expected', localize('objective')), group.start, group.start + 1)
		return
	}
	const node = parseRegion(
		args,
		args.vanilla('minecraft:objective', { usageType: 'reference' }),
		group.start,
		group.end,
	)
	if (node) {
		out.push(node)
	}
}

const NumberText = /^[-+]?(?:\d+\.?\d*|\.\d+)$/

function checkRandom(args: ArgsContext, from: number, to: number) {
	const body = args.text.slice(from, to)
	const dots = body.indexOf('..')
	if (dots < 0 || body.includes('%')) {
		return
	}
	for (const [start, end] of [[from, from + dots], [from + dots + 2, to]]) {
		if (!NumberText.test(args.text.slice(start, end).trim())) {
			report(
				args,
				localize(
					'mcfunction.parser.utility.placeholder.not-a-number',
					localeQuote(args.text.slice(start, end)),
				),
				start,
				Math.max(end, start + 1),
			)
		}
	}
}

/** `repeat{count}:"text"`: the count is a whole number or a placeholder, the text is quoted. */
function checkRepeat(args: ArgsContext, start: number, end: number) {
	const { text } = args
	const open = start + 'repeat'.length
	const close = balancedEnd(text.slice(0, end), open)
	const count = 'end' in close ? text.slice(open + 1, close.end - 1).trim() : ''
	const rest = 'end' in close ? text.slice(close.end, end).trim() : ''
	const countOk = /^[-+]?\d+(?:\.0+)?$/.test(count) || count.includes('%')
	if (!countOk || !/^:\s*"[^]*"$/.test(rest)) {
		report(args, localize('mcfunction.parser.utility.placeholder.repeat-format'), start, end)
	}
}

/**
 * Parses and checks the arguments of the placeholder key at `text[start..end]`. The nodes of what
 * it could parse are returned, for the placeholder to hold.
 */
export function parseKeyArguments(args: ArgsContext, start: number, end: number): core.AstNode[] {
	const { text } = args
	const nodes: core.AstNode[] = []
	const body = text.slice(start, end)
	if (body.startsWith('score:')) {
		const [target, name] = groups(text, start + 'score:'.length, end)
		if (!target || !name) {
			report(args, localize('mcfunction.parser.utility.placeholder.score-groups'), start, end)
			return nodes
		}
		scoreHolder(args, target, nodes)
		objective(args, name, nodes)
	} else if (body.startsWith('scoreboard_list:')) {
		const [kind, name, index] = groups(text, start + 'scoreboard_list:'.length, end)
		if (!kind || !name || !index) {
			report(args, localize('mcfunction.parser.utility.placeholder.list-groups'), start, end)
			return nodes
		}
		const type = text.slice(kind.start, kind.end).trim()
		if (!['name', 'score'].includes(type) && !type.includes('%')) {
			report(
				args,
				localize('expected', ['name', 'score']),
				kind.start,
				Math.max(kind.end, kind.start + 1),
			)
		}
		objective(args, name, nodes)
		const position = text.slice(index.start, index.end).trim()
		if (!position.includes('%') && !/^\d+$/.test(position)) {
			report(
				args,
				localize('mcfunction.parser.utility.placeholder.not-a-number', localeQuote(position)),
				index.start,
				Math.max(index.end, index.start + 1),
			)
		}
	} else if (body.startsWith('cursor_x{') || body.startsWith('cursor_y{')) {
		const [anchor] = groups(text, start + 'cursor_x'.length, end)
		const name = anchor && text.slice(anchor.start, anchor.end).trim()
		if (anchor && name && !name.includes('%') && !CursorAnchors.includes(name)) {
			report(args, localize('expected', CursorAnchors), anchor.start, anchor.end)
		}
	} else if (body.startsWith('repeat{')) {
		checkRepeat(args, start, end)
	} else if (body.startsWith('random=')) {
		checkRandom(args, start + 'random='.length, end)
	} else if (
		checkKeyFormat(
			text,
			start,
			end,
			(message, from, to, severity) => report(args, message, from, to, severity),
		)
	) {
		return nodes
	} else {
		const variable = parseVariableKey(body.trim())
		if (variable) {
			const nameStart = start + (body.length - body.trimStart().length) + variable.nameStart
			nodes.push(UtilityVariableNode.create(
				core.IndexMap.toOuterRange(
					args.src.indexMap,
					core.Range.create(nameStart, nameStart + variable.name.length),
				),
				variable.scope,
				variable.valueType,
				variable.name,
			))
		}
	}
	return nodes
}

/** Parses the selector of `%@sel[…]`, which is `text[start..end]` including the `@`. */
export function parseSelector(args: ArgsContext, start: number, end: number): core.AstNode[] {
	if (args.text.slice(start, end).includes('%')) {
		return []
	}
	const node = parseRegion(
		args,
		args.vanilla('minecraft:entity', { single_result: false, players_only: false }),
		start,
		end,
	)
	return node ? [node] : []
}
