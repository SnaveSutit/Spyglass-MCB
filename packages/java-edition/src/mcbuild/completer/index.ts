import * as core from '@spyglassmc/core'
import { CompletionItem, CompletionKind } from '@spyglassmc/core'
import { CommandNode } from '@spyglassmc/mcfunction'
import { TextDocument } from 'vscode-languageserver-textdocument'
import { fileBase, FUNCTION_CATEGORY, getTemplateData, TEMPLATE_CATEGORY } from '../binder/index.js'
import { importEdit, isTemplateInScope, relativeSpec } from '../imports.js'
import type { CompileTimeLoopNode } from '../node/index.js'
import {
	DirectoryDefinitionNode,
	JSON_REGISTRY_KEYWORDS,
	JsonFileNode,
	TemplateOverloadNode,
} from '../node/index.js'

export interface McbCompleterDeps {
	/** `mcf.completer.command`; mcfunction has no per-node command completer to dispatch to. */
	command: core.Completer<CommandNode>
	/** Parses a command from `src`, like the mcfunction parser. */
	parse: (src: core.Source, ctx: core.ParserContext) => CommandNode
}

const MCB_TLD_KEYWORDS = [
	'function',
	'dir',
	'clock',
	'import',
	'tag',
	'json',
	...JSON_REGISTRY_KEYWORDS,
	'worldgen',
	'IF',
	'REPEAT',
]
const MCBT_TLD_KEYWORDS = ['template', 'import']
const TEMPLATE_BODY_KEYWORDS = ['with', 'tld with', 'load', 'tick']
const STATEMENT_KEYWORDS = [
	'function',
	'schedule',
	'execute',
	'block',
	'return run',
	'eq',
	'tick',
	'load',
	'IF',
	'REPEAT',
]
/** Singular (1.21+) `tag` registries. */
const TAG_REGISTRIES = [
	'function',
	'block',
	'item',
	'entity_type',
	'fluid',
	'game_event',
	'worldgen/biome',
]
const SCHEDULE_MODES = ['append', 'replace']
const TIME_HINTS = ['1t', '1s', '1d']
const REFERENCE_PREFIXES: { label: string; detail: string }[] = [
	{ label: './', detail: 'relative to this file' },
	{ label: '../', detail: 'relative to the parent directory' },
	{ label: '^0', detail: 'the enclosing block' },
	{ label: '*', detail: 'project-absolute path' },
	{ label: '#', detail: 'function tag' },
]

type ContainerKind = 'mcb-tld' | 'mcbt-tld' | 'template-body' | 'statement' | 'unknown'

/** Nodes from `root` down to the deepest one containing `offset`. */
function pathTo(root: core.AstNode, offset: number): core.AstNode[] {
	const path: core.AstNode[] = []
	let current: core.AstNode | undefined = root
	while (current && core.Range.contains(current.range, offset, true)) {
		path.push(current)
		current = current.children?.find((c) => core.Range.contains(c.range, offset, true))
	}
	return path
}

/** Whether `offset` is in `node`'s body rather than its header. */
function inBody(node: core.AstNode, offset: number): boolean {
	const body = (node as { body?: core.AstNode }).body
	return !!body && core.Range.contains(body.range, offset, true)
}

function containerKind(
	path: core.AstNode[],
	offset: number,
	variant: 'mcb' | 'mcbt',
): ContainerKind {
	for (let i = path.length - 1; i >= 0; i--) {
		const node = path[i]
		switch (node.type) {
			case 'mcbuild:function_definition':
			case 'mcbuild:clock_definition':
			case 'mcbuild:schedule_block':
				return inBody(node, offset) ? 'statement' : 'unknown'
			case 'mcbuild:template_overload':
				return !(node as TemplateOverloadNode).tld
					? 'statement'
					: inBody(node, offset)
					? 'mcb-tld'
					: 'unknown'
			case 'mcbuild:compiletime_if':
			case 'mcbuild:compiletime_loop':
			case 'mcbuild:body':
				// Holds whatever the enclosing container does.
				continue
			case 'mcbuild:json_file':
				return 'unknown'
			case 'mcbuild:block':
			case 'mcbuild:tick_block':
			case 'mcbuild:load_block':
			case 'mcbuild:execute_block':
			case 'mcbuild:return_run':
				return 'statement'
			case 'mcbuild:template_definition':
				return 'template-body'
			case 'mcbuild:directory_definition':
				return inBody(node, offset) ? 'mcb-tld' : 'unknown'
			case 'mcbuild:entry':
				return variant === 'mcbt' ? 'mcbt-tld' : 'mcb-tld'
		}
	}
	return 'unknown'
}

function keywordItems(words: readonly string[], range: core.RangeLike): CompletionItem[] {
	return words.map((w) => CompletionItem.create(w, range, { kind: CompletionKind.Keyword }))
}

function declaredNames(ctx: core.CompleterContext, category: string): string[] {
	const symbols = ctx.symbols.getVisibleSymbols(category, ctx.doc.uri)
	return Object.entries(symbols).flatMap(([name, symbol]) =>
		core.SymbolUtil.isDeclared(symbol) ? [name] : []
	)
}

/**
 * Every template with an overload callable here (`tld with` ones at the top level); ones
 * not in scope add the import of their `.mcbt` when picked.
 */
function templateItems(
	ctx: core.CompleterContext,
	range: core.RangeLike,
	at: core.AstNode,
	tld: boolean,
): CompletionItem[] {
	return declaredNames(ctx, TEMPLATE_CATEGORY).flatMap((name) => {
		const symbol = ctx.symbols.query(ctx.doc, TEMPLATE_CATEGORY, name).symbol
		const overloads = getTemplateData(symbol)?.overloads ?? []
		if (overloads.length > 0 ? !overloads.some((o) => !!o.tld === tld) : tld) {
			return []
		}
		const definitions = symbol?.definition
		const file = definitions?.find((l) => l.uri.endsWith('.mcbt'))?.uri
		if (isTemplateInScope(definitions, at, ctx) || !file) {
			return CompletionItem.create(name, range, {
				kind: CompletionKind.Function,
				detail: 'mc-build template',
			})
		}
		return CompletionItem.create(name, range, {
			kind: CompletionKind.Function,
			detail: `mc-build template (import ${relativeSpec(ctx.doc.uri, file)})`,
			additionalEdits: [importEdit(ctx.doc, file)],
		})
	})
}

/** Runs the completer of the deepest non-mc-build node at the cursor. */
function delegate(path: core.AstNode[], ctx: core.CompleterContext): CompletionItem[] {
	for (let i = path.length - 1; i >= 0; i--) {
		const node = path[i]
		if (
			!node.type.startsWith('mcbuild:') && ctx.meta.hasCompleter(node.type)
		) {
			return ctx.meta.getCompleter(node.type)(node, ctx)
		}
	}
	return []
}

/** The data file whose JSON body holds the cursor, where mc-build's line rules don't apply. */
function jsonFileAt(path: core.AstNode[]): JsonFileNode | undefined {
	const index = path.findIndex(JsonFileNode.is)
	return index !== -1 && path[index + 1]?.type === 'mcbuild:json_value'
			&& path[index + 2]?.type.startsWith('json:')
		? path[index] as JsonFileNode
		: undefined
}

type RefScheme = 'none' | 'relative' | 'absolute' | 'parent' | 'id'

function refScheme(typed: string): RefScheme {
	if (typed.startsWith('./') || typed.startsWith('../') || typed === '.' || typed === '..') {
		return 'relative'
	}
	if (typed.startsWith('*')) {
		return 'absolute'
	}
	if (typed.startsWith('^')) {
		return 'parent'
	}
	if (typed.includes(':')) {
		return 'id'
	}
	return 'none'
}

/** Shortest `./` / `../` path from `anchor` to `target`, if `target` isn't `anchor`. */
function relativeSpelling(
	anchor: readonly string[],
	target: readonly string[],
): string | undefined {
	let common = 0
	while (
		common < anchor.length && common < target.length && anchor[common] === target[common]
	) {
		common++
	}
	const ups = anchor.length - common
	const downs = target.slice(common)
	if (downs.length === 0) {
		return undefined
	}
	return ups === 0 ? `./${downs.join('/')}` : `${'../'.repeat(ups)}${downs.join('/')}`
}

/** Function reference targets, spelled to match the sigil typed so far. */
function referenceItems(
	ctx: core.CompleterContext,
	range: core.RangeLike,
	typedSoFar: string,
	dirStack: readonly string[],
): CompletionItem[] {
	const items: CompletionItem[] = []
	const isTag = typedSoFar.startsWith('#')
	const rest = isTag ? typedSoFar.slice(1) : typedSoFar
	const scheme = refScheme(rest)
	const tag = isTag ? '#' : ''

	if (!isTag && scheme === 'none') {
		for (const p of REFERENCE_PREFIXES) {
			items.push(CompletionItem.create(p.label, range, {
				kind: CompletionKind.Operator,
				detail: p.detail,
			}))
		}
	}
	if (scheme === 'parent') {
		for (const depth of ['^0', '^1', '^2']) {
			items.push(CompletionItem.create(`${tag}${depth}`, range, {
				kind: CompletionKind.Operator,
				detail: 'enclosing block',
			}))
		}
		return items
	}

	const base = fileBase(ctx.doc.uri)
	const anchor = base ? [...base.path, ...dirStack] : undefined
	const seen = new Set<string>()
	const add = (label: string, detail: string) => {
		// After a sigil, only offer spellings that extend what was typed.
		if (scheme !== 'none' && !label.startsWith(typedSoFar)) {
			return
		}
		if (seen.has(label)) {
			return
		}
		seen.add(label)
		items.push(CompletionItem.create(label, range, { kind: CompletionKind.Function, detail }))
	}

	const ids = [
		...declaredNames(ctx, 'function').map((n) => [n, 'function'] as const),
		...declaredNames(ctx, FUNCTION_CATEGORY).map((n) => [n, 'mc-build function'] as const),
	]
	for (const [id, detail] of ids) {
		const colon = id.indexOf(':')
		if ((scheme === 'none' || scheme === 'id') && colon >= 0) {
			add(`${tag}${id}`, detail)
		}
		if (colon < 0 || !base || !anchor) {
			continue
		}
		const ns = id.slice(0, colon)
		const path = id.slice(colon + 1).split('/')
		if (ns !== base.namespace) {
			continue
		}
		if (scheme === 'absolute') {
			add(`${tag}*${path.join('/')}`, detail)
		} else if (scheme === 'relative' || scheme === 'none') {
			const rel = relativeSpelling(anchor, path)
			if (rel) {
				add(`${tag}${rel}`, detail)
			}
		}
	}
	return items
}

/** Start of the logical line at `offset`, following `\` continuations upward. */
function logicalLineStart(text: string, offset: number): number {
	let start = text.lastIndexOf('\n', offset - 1) + 1
	while (start > 0) {
		const prevStart = text.lastIndexOf('\n', start - 2) + 1
		if (!/\\[ \t]*\r?$/.test(text.slice(prevStart, start - 1))) {
			break
		}
		start = prevStart
	}
	return start
}

/**
 * The last command starting on the cursor's logical line before it. Containment alone
 * misses a cursor after a trailing space (`execute |`).
 */
export function embeddedCommandAt(
	root: core.DeepReadonly<core.AstNode>,
	ctx: Pick<core.CompleterContext, 'doc' | 'offset'>,
): core.DeepReadonly<CommandNode> | undefined {
	const lineStart = logicalLineStart(ctx.doc.getText(), ctx.offset)
	let best: core.DeepReadonly<CommandNode> | undefined
	const visit = (n: core.DeepReadonly<core.AstNode>) => {
		if (
			CommandNode.is(n)
			&& n.range.start >= lineStart && n.range.start <= ctx.offset
			&& (!best || n.range.start >= best.range.start)
		) {
			best = n
		}
		for (const c of n.children ?? []) {
			visit(c)
		}
	}
	visit(root)
	return best
}

/** A `\` continuation, or a plain line break, with the indentation of the next line. */
const LINE_BREAK = /(\\[ \t]*)?\r?\n[ \t]*/g

/**
 * Completes the statement starting at `start` as one command. mc-build ends a line's command at
 * its first `{` and reads the rest as a block, which would hide multi-line NBT from the
 * command parser: `\` continuations are joined and other line breaks become spaces.
 */
function completeStatement(
	start: number,
	end: number,
	ctx: core.CompleterContext,
	deps: McbCompleterDeps,
): CompletionItem[] {
	const text = ctx.doc.getText().slice(start, end)
	// Like the tokenizer's maps: a base pair, then one zero-width pair per removed gap.
	const indexMap: core.IndexMap = [{
		inner: core.Range.create(0),
		outer: core.Range.create(start),
	}]
	let merged = ''
	let from = 0
	for (const match of text.matchAll(LINE_BREAK)) {
		merged += text.slice(from, match.index)
		const joined = Boolean(match[1])
		if (!joined) {
			merged += ' '
		}
		indexMap.push({
			inner: core.Range.create(merged.length),
			outer: core.Range.create(
				start + match.index + (joined ? 0 : 1),
				start + match.index + match[0].length,
			),
		})
		from = match.index + match[0].length
	}
	merged += text.slice(from)
	// Value completers need the checker's type info. Its symbol usages are private to a throwaway
	// URI, cleared again so they never reach find-references.
	const uri = `${ctx.doc.uri}#completion`
	const doc = TextDocument.create(uri, ctx.doc.languageId, ctx.doc.version, merged)
	const err = new core.ErrorReporter()
	const node = deps.parse(new core.Source(merged), { ...ctx, doc, err })
	core.AstNode.setParents(node)
	const innerCtx = { ...ctx, doc, offset: core.IndexMap.toInnerOffset(indexMap, ctx.offset) }
	try {
		ctx.meta.getChecker(node.type)(node, {
			...innerCtx,
			err,
			ensureBindingStarted: () => Promise.resolve(),
		})
	} finally {
		ctx.symbols.clear({ uri })
	}
	const toOuter = (range: core.Range) => core.IndexMap.toOuterRange(indexMap, range)
	return deps.command(node, innerCtx).map((item) => ({
		...item,
		range: toOuter(item.range),
		additionalEdits: item.additionalEdits?.map((e) => ({ ...e, range: toOuter(e.range) })),
	}))
}

function commandItems(
	root: core.AstNode,
	ctx: core.CompleterContext,
	deps: McbCompleterDeps,
): CompletionItem[] {
	const found = embeddedCommandAt(root, ctx)
	if (!found) {
		return deps.command(CommandNode.mock(ctx.offset), ctx)
	}
	if (!ctx.doc.getText().slice(found.range.end, ctx.offset).includes('{')) {
		return deps.command(found, ctx)
	}
	const statement = found.parent
	const end = Math.max(ctx.offset, statement?.range.end ?? 0)
	return completeStatement(found.range.start, end, ctx, deps)
}

/** Names mc-build puts in scope for every `<% %>` / `<%% %%>` script. */
const ScriptGlobals: readonly [name: string, detail: string][] = [
	['REPEAT', 'compile-time range or iterable'],
	['config', 'mcb.config.js export'],
	['global', 'data shared across files'],
	['store', 'scratch object'],
	['isMacro', 'whether the line is a macro'],
	['embed', 'embed a block or template'],
	['context', 'compiler context'],
]
/** Extra names in `<%% %%>` blocks. */
const MultilineScriptGlobals: readonly [name: string, detail: string][] = [
	['emit', 'emit an mc-build line'],
	['require', 'Node.js require'],
]
/** Fields mc-build reads from `mcb.config.js`. */
const ConfigFields = [
	'libDir',
	'generatedDirName',
	'internalScoreboardName',
	'eqVarScoreboardName',
	'eqConstScoreboardName',
	'header',
	'dontEmitComments',
	'formatVersion',
	'features',
]

/** `'multiline'` / `'inline'` when `offset` is inside `<%% %%>` / `<% %>`. */
function scriptAt(text: string, offset: number): 'multiline' | 'inline' | undefined {
	const open = text.lastIndexOf('<%', offset - 1)
	if (open < 0 || text.lastIndexOf('%>', offset - 1) > open) {
		return undefined
	}
	const multiline = text.lastIndexOf('<%%', offset - 1)
	return multiline >= 0 && multiline >= open - 1 ? 'multiline' : 'inline'
}

/** Script globals, enclosing template params and `REPEAT … as` vars, or `config.` fields. */
function scriptItems(
	text: string,
	offset: number,
	script: 'multiline' | 'inline',
	path: readonly core.AstNode[],
): CompletionItem[] {
	const word = /[\w$]*$/.exec(text.slice(0, offset))![0]
	const range = core.Range.create(offset - word.length, offset)
	if (text.slice(0, offset - word.length).endsWith('config.')) {
		return ConfigFields.map((f) =>
			CompletionItem.create(f, range, { kind: CompletionKind.Property })
		)
	}
	const names = new Map<string, [detail: string, kind: CompletionKind]>()
	for (const node of path) {
		if (TemplateOverloadNode.is(node)) {
			for (const p of node.params.filter((p) => p.kind !== 'literal')) {
				names.set(p.name.value, [`template param: ${p.kind}`, CompletionKind.Variable])
			}
		} else if (node.type === 'mcbuild:compiletime_loop') {
			for (const v of (node as CompileTimeLoopNode).vars) {
				names.set(v.value, ['REPEAT variable', CompletionKind.Variable])
			}
		}
	}
	const globals = script === 'multiline'
		? [...ScriptGlobals, ...MultilineScriptGlobals]
		: ScriptGlobals
	for (const [name, detail] of globals) {
		if (!names.has(name)) {
			names.set(name, [detail, CompletionKind.Constant])
		}
	}
	return [...names].map(([name, [detail, kind]]) =>
		CompletionItem.create(name, range, { kind, detail })
	)
}

export function entry(deps: McbCompleterDeps): core.Completer<core.AstNode> {
	return (node, ctx) => complete(node as core.AstNode, ctx, deps)
}

const complete = (
	node: core.AstNode,
	ctx: core.CompleterContext,
	deps: McbCompleterDeps,
): CompletionItem[] => {
	const text = ctx.doc.getText()
	const variant: 'mcb' | 'mcbt' = ctx.doc.uri.endsWith('.mcbt') ? 'mcbt' : 'mcb'

	const physicalStart = text.lastIndexOf('\n', ctx.offset - 1) + 1
	// Continuation lines (`\`) complete as one logical line, like the tokenizer joins them.
	const linePrefix = text
		.slice(logicalLineStart(text, ctx.offset), ctx.offset)
		.replace(/\\[ \t]*\r?\n[ \t]*/g, '')
	const trimmed = linePrefix.replace(/^\s+/, '')
	const word = /[\w./^*#$:-]*$/.exec(text.slice(physicalStart, ctx.offset))?.[0] ?? ''
	const wordRange = core.Range.create(ctx.offset - word.length, ctx.offset)

	const path = pathTo(node, ctx.offset)
	const script = scriptAt(text, ctx.offset)
	const jsonFile = jsonFileAt(path)
	// A new line only opens completion in JSON bodies, like in JSON files.
	if (ctx.triggerCharacter === '\n' && (!jsonFile || script)) {
		return []
	}
	if (script) {
		return scriptItems(text, ctx.offset, script, path)
	}
	if (jsonFile) {
		return core.completer.dispatch(jsonFile, ctx)
	}
	const dirStack = path
		.filter(DirectoryDefinitionNode.is)
		.map((n) => n.id.value)
	const container = containerKind(path, ctx.offset, variant)

	// Past the first word, a line that isn't an mc-build statement is a command or JSON.
	const hasSpace = /\S\s/.test(trimmed)
	const looksLikeCommand = hasSpace
		&& !/^(function|schedule|import|tag)\b/.test(trimmed)
	if (looksLikeCommand || trimmed.startsWith('/')) {
		const delegated = delegate(path, ctx)
		if (delegated.length > 0) {
			return delegated
		}
		if (container === 'statement') {
			return commandItems(node, ctx, deps)
		}
	}

	// Paths come from the async `importCompletion` provider, which can read the disk.
	if (/^import\s+\S*$/.test(trimmed)) {
		return []
	}

	const fnRefMatch = /^function\s+\S+\s+(\S*)$/.exec(trimmed)
		|| /^function\s+(\S*)$/.exec(trimmed)
	if (fnRefMatch && container === 'statement') {
		return referenceItems(ctx, wordRange, fnRefMatch[1] ?? '', dirStack)
	}

	const schedMatch = /^schedule\s+(.*)$/.exec(trimmed)
	if (schedMatch) {
		const rest = schedMatch[1]
		if (/^\S*$/.test(rest)) {
			return [
				CompletionItem.create('function', wordRange, { kind: CompletionKind.Keyword }),
				CompletionItem.create('clear', wordRange, { kind: CompletionKind.Keyword }),
				...TIME_HINTS.map((t) =>
					CompletionItem.create(t, wordRange, { kind: CompletionKind.Unit })
				),
			]
		}
		const schedFnRef = /^function\s+(\S*)$/.exec(rest)
		if (schedFnRef) {
			return referenceItems(ctx, wordRange, schedFnRef[1], dirStack)
		}
		if (/^function\s+\S+\s+\S*$/.test(rest)) {
			return TIME_HINTS.map((t) =>
				CompletionItem.create(t, wordRange, { kind: CompletionKind.Unit })
			)
		}
		if (/\d[tsd]?\s+\S*$/.test(rest)) {
			return keywordItems(SCHEDULE_MODES, wordRange)
		}
		const clearRef = /^clear\s+(\S*)$/.exec(rest)
		if (clearRef) {
			return referenceItems(ctx, wordRange, clearRef[1], dirStack)
		}
	}

	if (/^tag\s+\S*$/.test(trimmed) && variant === 'mcb') {
		return TAG_REGISTRIES.map((r) =>
			CompletionItem.create(r, wordRange, { kind: CompletionKind.EnumMember })
		)
	}

	const refNode = [...path].reverse().find((n) => n.type === 'mcbuild:reference')
	if (refNode) {
		return referenceItems(ctx, refNode.range, word, dirStack)
	}

	if (!hasSpace) {
		switch (container) {
			case 'statement':
				return [
					...keywordItems(STATEMENT_KEYWORDS, wordRange),
					...templateItems(ctx, wordRange, path[path.length - 1] ?? node, false),
					...commandItems(node, ctx, deps),
				]
			case 'template-body':
				return keywordItems(TEMPLATE_BODY_KEYWORDS, wordRange)
			case 'mcbt-tld':
				return keywordItems(MCBT_TLD_KEYWORDS, wordRange)
			case 'mcb-tld':
				return [
					...keywordItems(MCB_TLD_KEYWORDS, wordRange),
					...templateItems(ctx, wordRange, path[path.length - 1] ?? node, true),
				]
		}
	}

	if (container === 'statement') {
		return commandItems(node, ctx, deps)
	}
	return delegate(path, ctx)
}
