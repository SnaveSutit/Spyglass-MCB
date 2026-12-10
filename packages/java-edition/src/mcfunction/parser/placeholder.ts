import * as core from '@spyglassmc/core'
import { localeQuote, localize } from '@spyglassmc/locales'
import * as mcf from '@spyglassmc/mcfunction'
import type { ArgsContext } from './placeholderArgs.js'
import { parseKeyArguments, parseSelector } from './placeholderArgs.js'
import type { KeyInfo, ValueKind } from './placeholderKeys.js'
import { classifyKey, dummyFor, isSelectorOnlyKey, missingTwitchColon } from './placeholderKeys.js'
import type { MathIssue } from './placeholderMath.js'
import { blockLookup, checkMath } from './placeholderMath.js'
import type { PlaceholderSpan } from './placeholderScan.js'
import { scanPlaceholders, SelectorLetters, topLevelCommas } from './placeholderScan.js'
import type { Vanilla } from './utilityShared.js'

/*
 * The argument of Utility's `/placeholder` and `/%`: any command, with placeholders in it that
 * Utility expands before the command runs. Each placeholder is swapped for a stand-in value of the
 * right shape, the command is parsed as usual, and the placeholder nodes are put back.
 */

export interface PlaceholderNode extends core.AstNode {
	type: 'mcfunction:utility_placeholder'
	kind: 'key' | 'math'
	/** The `@x[…]` part, if any. */
	selector?: string
	/** The text between `(`/`{` and its closer. */
	body: string
	bodyRange: core.Range
	info?: KeyInfo
	/** Placeholders inside this one. */
	children: core.AstNode[]
}

export interface PlaceholderTemplateNode extends core.AstNode {
	type: 'mcfunction:utility_placeholder_template'
	children: (PlaceholderNode | mcf.CommandNode)[]
}

let commandTree: mcf.RootTreeNode | undefined

/** Sets the command tree that templates are parsed against. */
export function setPlaceholderTree(tree: mcf.RootTreeNode): void {
	commandTree = tree
}

/** The command tree that templates are parsed against. */
export function getPlaceholderTree(): mcf.RootTreeNode | undefined {
	return commandTree
}

/** Stand-ins tried, in order, after the ones that suit a key. */
const Samples = [
	'1',
	'@s',
	'text',
	'minecraft:stone',
	'true',
	'~',
	'0 0 0',
	'1t',
	'1..',
	'#minecraft:logs',
	'{}',
	'[]',
	'"text"',
	'ffffff',
]

/** At most this many tries for one template, so a long line of odd placeholders stays quick. */
const MaxAttempts = 150

const RunPlaceholder = /\brun\s+\/?(?:placeholder|%)(?=\s)/

/**
 * Where Utility stops expanding placeholders: at an `execute … run placeholder`, which expands
 * its own once `as`, `at` and the like have set what they mean. The `placeholder` there parses
 * the rest of the line itself.
 */
function expansionEnd(text: string, start: number): number {
	const rest = text.slice(start)
	const run = /^\s*\/?execute\b/.test(rest) ? RunPlaceholder.exec(rest) : undefined
	return run ? start + run.index + run[0].length : text.length
}

/** Reports against the text of the whole line, in the outer coordinates of `src`. */
class Reporter {
	constructor(private readonly src: core.Source, private readonly ctx: core.ParserContext) {}

	report(
		message: string,
		start: number,
		end: number,
		severity = core.ErrorSeverity.Error,
	) {
		const range = core.IndexMap.toOuterRange(this.src.indexMap, core.Range.create(start, end))
		this.ctx.err.report(message, range, severity)
	}

	outer(start: number, end: number): core.Range {
		return core.IndexMap.toOuterRange(this.src.indexMap, core.Range.create(start, end))
	}
}

function reportProblem(text: string, span: PlaceholderSpan, reporter: Reporter): boolean {
	const problem = span.problem
	if (!problem) {
		return false
	}
	switch (problem.type) {
		case 'unclosed':
			reporter.report(
				localize(
					'mcfunction.parser.utility.placeholder.unclosed',
					localeQuote(problem.expected),
				),
				span.start,
				Math.max(problem.offset, span.start + 1),
			)
			break
		case 'mismatch':
			reporter.report(
				localize(
					'mcfunction.parser.utility.placeholder.mismatch',
					localeQuote(problem.expected),
				),
				problem.offset,
				problem.offset + 1,
			)
			break
		case 'selector-letter':
			reporter.report(
				localize(
					'mcfunction.parser.utility.placeholder.selector-letter',
					localeQuote(text[problem.offset] ?? ''),
					[...SelectorLetters].join(', '),
				),
				problem.offset,
				problem.offset + 1,
			)
			break
		case 'selector-incomplete':
			reporter.report(
				localize('mcfunction.parser.utility.placeholder.selector-incomplete'),
				span.start,
				Math.max(problem.offset, span.start + 2),
			)
			break
	}
	return problem.type !== 'selector-letter'
}

function checkKey(
	body: string,
	start: number,
	hasSelector: boolean,
	nested: PlaceholderSpan[],
	reporter: Reporter,
): KeyInfo | undefined {
	const key = body.trim()
	if (nested.length > 0 || key === '') {
		return { value: 'any' }
	}
	const end = start + body.length
	if (hasSelector && isSelectorOnlyKey(key)) {
		return { value: 'int' }
	}
	const info = classifyKey(key)
	if (!info) {
		const message = isSelectorOnlyKey(key)
			? localize('mcfunction.parser.utility.placeholder.needs-selector', localeQuote(key))
			: missingTwitchColon(key)
			? localize('mcfunction.parser.utility.placeholder.twitch-colon', localeQuote(key))
			: localize('mcfunction.parser.utility.placeholder.unknown-key', localeQuote(key))
		reporter.report(message, start, end, core.ErrorSeverity.Warning)
		return { value: 'any' }
	}
	if (info.quirk === 'always-zero') {
		reporter.report(
			localize('mcfunction.parser.utility.placeholder.always-zero', localeQuote(key)),
			start,
			end,
			core.ErrorSeverity.Warning,
		)
	}
	return info
}

/** Reports what's wrong with the math, and returns the `(key)` values in it. */
function checkMathBody(text: string, span: PlaceholderSpan, reporter: Reporter): MathIssue[] {
	const keys: MathIssue[] = []
	if (text.slice(span.body.start, span.body.end).trim() === '') {
		return keys
	}
	for (const issue of checkMath(text, span.body.start, span.body.end, !!span.selector)) {
		if (issue.kind === 'key') {
			keys.push(issue)
			const info = classifyKey(issue.text)
			if (!info && !scanPlaceholders(issue.text).length) {
				reporter.report(
					localize(
						'mcfunction.parser.utility.placeholder.unknown-key',
						localeQuote(issue.text),
					),
					issue.start,
					issue.end,
					core.ErrorSeverity.Warning,
				)
			}
			continue
		}
		const severity = issue.kind === 'rounding-step'
			? core.ErrorSeverity.Warning
			: core.ErrorSeverity.Error
		reporter.report(
			localize(
				`mcfunction.parser.utility.placeholder.math.${issue.kind}`,
				localeQuote(issue.text),
			),
			issue.start,
			Math.max(issue.end, issue.start + 1),
			severity,
		)
	}
	return keys
}

/**
 * Builds the node for `span`, and reports what's wrong with it. Placeholders inside it are children.
 */
function buildPlaceholder(
	text: string,
	span: PlaceholderSpan,
	reporter: Reporter,
	args: ArgsContext,
): PlaceholderNode {
	const body = text.slice(span.body.start, span.body.end)
	const nestedSpans = span.problem
		? []
		: scanPlaceholders(text.slice(0, span.body.end), span.body.start)
	const node: PlaceholderNode = {
		type: 'mcfunction:utility_placeholder',
		range: reporter.outer(span.start, span.end),
		kind: span.kind,
		selector: span.selector ? text.slice(span.selector.start, span.selector.end) : undefined,
		body,
		bodyRange: reporter.outer(span.body.start, span.body.end),
		children: nestedSpans.map((nested) => buildPlaceholder(text, nested, reporter, args)),
	}
	if (reportProblem(text, span, reporter)) {
		node.info = { value: 'any' }
		return node
	}
	if (span.selector && span.problem?.type !== 'selector-letter') {
		node.children.unshift(...parseSelector(args, span.selector.start, span.selector.end))
	}
	if (span.kind === 'key') {
		node.info = checkKey(body, span.body.start, !!span.selector, nestedSpans, reporter)
		node.children.push(...parseKeyArguments(args, span.body.start, span.body.end))
	} else {
		node.info = { value: isLookup(text, span) ? 'id' : 'float' }
		const keys = checkMathBody(text, span, reporter)
		node.children.push(...keys.flatMap((key) => parseKeyArguments(args, key.start, key.end)))
	}
	return node
}

/** `%@sel{(block_id) y-1}` is one block id, not numbers. */
function isLookup(text: string, span: PlaceholderSpan): boolean {
	return !!span.selector && !!blockLookup(text, span.body.start, span.body.end)
}

/** How many stand-in values a placeholder expands to: one per top-level comma-separated part. */
function partCount(text: string, span: PlaceholderSpan): number {
	return span.kind === 'math' && !isLookup(text, span)
		? topLevelCommas(text, span.body.start, span.body.end).length + 1
		: 1
}

interface Replacement {
	/** In the original text. */
	start: number
	end: number
	dummy: string
}

/**
 * The index map of `text` with `replacements` applied: the pairs of `base` moved to where their
 * text now is, and one pair per replacement that maps the whole stand-in to the whole placeholder.
 */
function replacementMap(base: core.IndexMap, replacements: Replacement[]): core.IndexMap {
	const toReplaced = (offset: number): number => {
		let shift = 0
		for (const { start, end, dummy } of replacements) {
			if (offset >= end) {
				shift += dummy.length - (end - start)
			} else if (offset > start) {
				return start + shift
			}
		}
		return offset + shift
	}
	const inside = (offset: number) => replacements.some((r) => offset > r.start && offset < r.end)
	const pairs: core.IndexMap = base
		.filter((pair) => !inside(pair.inner.start))
		.map((pair) => ({
			inner: core.Range.create(toReplaced(pair.inner.start), toReplaced(pair.inner.end)),
			outer: pair.outer,
		}))
	let shift = 0
	for (const { start, end, dummy } of replacements) {
		pairs.push({
			inner: core.Range.create(start + shift, start + shift + dummy.length),
			outer: core.IndexMap.toOuterRange(base, core.Range.create(start, end)),
		})
		shift += dummy.length - (end - start)
	}
	return pairs.sort((a, b) => a.inner.start - b.inner.start)
}

interface Attempt {
	command: mcf.CommandNode
	errors: core.LanguageError[]
	map: core.IndexMap
}

function parseWith(
	src: core.Source,
	startInner: number,
	replacements: Replacement[],
	ctx: core.ParserContext,
	argument: mcf.ArgumentParserGetter,
): Attempt {
	let text = ''
	let from = 0
	for (const { start, end, dummy } of replacements) {
		text += src.string.slice(from, start) + dummy
		from = end
	}
	text += src.string.slice(from)
	const map = replacementMap(src.indexMap, replacements)
	const sub = new core.Source(text, map)
	sub.innerCursor = startInner
	const err = new core.ErrorReporter(ctx.err.source)
	const command = mcf.command(commandTree!, argument)(sub, { ...ctx, err })
	return { command, errors: err.errors, map }
}

function candidates(kind: ValueKind, parts: number): string[] {
	const list = [...new Set([dummyFor(kind), ...Samples])]
	return list.map((dummy) => Array(parts).fill(dummy).join(' '))
}

type Located = { range: core.Range; node: PlaceholderNode; droppable: boolean }

/** Replaces the nodes that came from a stand-in with the placeholder they stand for. */
function restorePlaceholders(parent: core.AstNode, located: Located[], placed: Set<Located>): void {
	const children = parent.children
	if (!children) {
		return
	}
	for (let i = 0; i < children.length; i++) {
		const child = children[i]
		const hit = located.find(({ range }) =>
			child.range.end > child.range.start
			&& child.range.start >= range.start && child.range.end <= range.end
		)
		if (!hit || child.type === 'mcfunction:command_child') {
			restorePlaceholders(child, located, placed)
		} else if (placed.has(hit)) {
			children.splice(i--, 1)
		} else {
			placed.add(hit)
			children[i] = hit.node
		}
	}
}

/**
 * Adds a placeholder that sits inside a larger node, like a word or a string that has other text
 * around it, to the innermost command child that holds it.
 */
function attachPlaceholder(parent: core.AstNode, placeholder: PlaceholderNode): boolean {
	const { start, end } = placeholder.range
	const holder = parent.children?.find((child) =>
		child.range.start <= start && end <= child.range.end
	)
	if (holder && attachPlaceholder(holder, placeholder)) {
		return true
	}
	if (parent.type !== 'mcfunction:command_child' || !parent.children) {
		return false
	}
	const at = parent.children.findIndex((child) => child.range.start > start)
	parent.children.splice(at < 0 ? parent.children.length : at, 0, placeholder)
	return true
}

/**
 * The parser of the template argument, for `argument` as the getter that finds Utility's types.
 */
export function placeholderTemplate(
	argument: mcf.ArgumentParserGetter,
	vanilla: Vanilla,
): core.InfallibleParser<PlaceholderTemplateNode> {
	return (src, ctx) => {
		const startInner = src.innerCursor
		const text = src.string
		const ans: PlaceholderTemplateNode = {
			type: 'mcfunction:utility_placeholder_template',
			range: core.Range.create(src),
			children: [],
		}
		const reporter = new Reporter(src, ctx)
		const spans = scanPlaceholders(text.slice(0, expansionEnd(text, startInner)), startInner)
		const args: ArgsContext = { text, src, ctx, vanilla }
		const nodes = spans.map((span) => buildPlaceholder(text, span, reporter, args))

		let replacements: Replacement[] = []
		const choices = spans.map((span, i) => ({
			span,
			node: nodes[i],
			parts: partCount(text, span),
			index: i,
		}))
		for (const { span, node, parts } of choices) {
			replacements.push({
				start: span.start,
				end: span.end,
				dummy: Array(parts).fill(dummyFor(node.info?.value ?? 'any')).join(' '),
			})
		}
		let attempts = 0
		let current = parseWith(src, startInner, replacements, ctx, argument)
		const droppable = new Set<number>()
		for (const { node, parts, index } of choices) {
			if (current.errors.length === 0 || attempts >= MaxAttempts) {
				break
			}
			let best = current
			let bestDummy = replacements[index].dummy
			for (const dummy of candidates(node.info?.value ?? 'any', parts)) {
				if (dummy === replacements[index].dummy || attempts++ >= MaxAttempts) {
					continue
				}
				const trial = replacements.map((r, i) => i === index ? { ...r, dummy } : r)
				const attempt = parseWith(src, startInner, trial, ctx, argument)
				if (attempt.errors.length < best.errors.length) {
					best = attempt
					bestDummy = dummy
				}
				if (best.errors.length === 0) {
					break
				}
			}
			replacements = replacements.map((r, i) => i === index ? { ...r, dummy: bestDummy } : r)
			current = best
			if (
				current.errors.length > 0 && ['any', 'text', 'word'].includes(node.info?.value ?? 'any')
			) {
				droppable.add(index)
			}
		}

		const located: Located[] = choices.map(({ span, node, index }) => ({
			range: node.range,
			node,
			droppable: droppable.has(index),
		}))
		for (const error of current.errors) {
			const inDroppable = located.some(({ range, droppable }) =>
				droppable && error.range.start >= range.start && error.range.end <= range.end
			)
			if (!inDroppable) {
				ctx.err.errors.push(error)
			}
		}
		const placed = new Set<Located>()
		restorePlaceholders(current.command, located, placed)
		for (const item of located) {
			if (!placed.has(item)) {
				attachPlaceholder(current.command, item.node)
			}
		}
		ans.children.push(current.command)
		src.innerCursor = text.length
		ans.range.end = src.cursor
		return ans
	}
}
