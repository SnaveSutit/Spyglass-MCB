import * as core from '@spyglassmc/core'
import * as mcdoc from '@spyglassmc/mcdoc'
import type {
	JsonArrayNode,
	JsonNode,
	JsonObjectNode,
	JsonPrimitiveNode,
	JsonStringNode,
} from '../node/index.js'

const array: core.Completer<JsonArrayNode> = (node, ctx) => {
	const index = core.binarySearch(node.children, ctx.offset, (n, o) => {
		return core.Range.compareOffset(n.range, o, true)
	})
	const item = index >= 0 ? node.children[index] : undefined
	if (item?.value) {
		return ctx.meta.getCompleter(item.value.type)(item.value, ctx)
	}
	if (node.typeDef?.kind === 'list') {
		const completions = valuesAt(node.typeDef.item, ctx.offset, ctx, unquotableOf(node))
		if (ctx.offset < (node.children[node.children.length - 1]?.range.start ?? 0)) {
			return completions.map(c => ({ ...c, insertText: c.insertText + ',' }))
		}
		return completions
	}
	return []
}

const record = core.completer.record<JsonStringNode, JsonNode, JsonObjectNode>({
	key: (record, pair, ctx, range, iv, ipe, existingKeys) =>
		keyItems(record, ctx, pair?.key ?? range, iv, ipe, existingKeys),
	value: (record, pair, ctx, range) => {
		if (pair.value) {
			return ctx.meta.getCompleter(pair.value.type)(pair.value, ctx)
		}
		if (pair.key && record.typeDef) {
			const pairKey = pair.key.value
			const field = mcdoc.runtime.completer.getFields(record.typeDef, ctx)
				.find(({ key }) => key === pairKey)
				?.field.type
			if (field) {
				return valuesAt(field, range, ctx, unquotableOf(record))
			}
		}
		return []
	},
})

const object: core.Completer<JsonObjectNode> = (node, ctx) => {
	// JSON's parser skips an unquoted word, so no key node is there for `record` to find.
	const word = bareWordAt(ctx)
	const inChild = node.children.some(({ key, value }) =>
		[key, value].some((n) =>
			n && !core.Range.isEmpty(n.range) && core.Range.contains(n, ctx.offset, true)
		)
	)
	if (
		word && !inChild && node.innerRange && core.Range.contains(node.innerRange, ctx.offset, true)
	) {
		const before = ctx.doc.getText().slice(0, word.start).trimEnd()
		if (!before.endsWith(':')) {
			const keys = node.children.flatMap((n) => n.key ? [n.key] : [])
			const hasNextPair = node.children.some((n) => n.key && n.range.start >= word.end)
			return keyItems(node, ctx, word, true, hasNextPair, keys)
				.map((item) => ({ ...item, filterText: item.label }))
		}
	}
	return record(node, ctx)
}

function keyItems(
	record: core.DeepReadonly<JsonObjectNode>,
	ctx: core.CompleterContext,
	range: core.RangeLike,
	insertValue: boolean,
	insertPairEnd: boolean,
	existingKeys: core.DeepReadonly<JsonStringNode>[],
): core.CompletionItem[] {
	if (!record.typeDef) {
		return []
	}
	const keySet = new Set(existingKeys.map(n => n.value))
	// A key the user started with a quote stays quoted.
	const typedQuote = !!(range as Partial<core.DeepReadonly<JsonStringNode>>).quote
	return mcdoc.runtime.completer
		.getFields(record.typeDef, ctx)
		.filter(({ key }) => !keySet.has(key))
		.map(({ key, field, valueKind }) => {
			const value = insertValue ? valueSnippet(valueKind) : undefined
			const spelling = quoted(key, typedQuote || !canBeUnquoted(key, unquotableOf(record)))
			return core.CompletionItem.create(key, range, {
				kind: core.CompletionKind.Field,
				detail: mcdoc.McdocType.toString(field.type as core.Mutable<mcdoc.McdocType>),
				documentation: field.desc,
				deprecated: field.deprecated,
				sortText: field.optional ? '$b' : '$a', // sort above hardcoded $schema
				filterText: spelling,
				insertText: `${spelling}${value === undefined ? '' : `: ${value}`}${
					insertPairEnd ? ',' : ''
				}`,
				// Offer the value straight away, but not for a number, or for an object or
				// list, where Enter should make a new line first.
				retrigger: value !== undefined && !['${1:0}', '{$1}', '[$1]'].includes(value),
				// A key's range is its whole quoted string, closing quote included.
				replacesRange: true,
			})
		})
}

/** The snippet VS Code's JSON support inserts for a property's value, by its kind. */
function valueSnippet(kind: mcdoc.runtime.completer.ValueKind | undefined): string {
	switch (kind) {
		case 'string':
			return '"$1"'
		case 'struct':
			return '{$1}'
		case 'list':
		case 'byte_array':
		case 'int_array':
		case 'long_array':
			return '[$1]'
		case 'byte':
		case 'short':
		case 'int':
		case 'long':
		case 'float':
		case 'double':
			return '${1:0}'
		default:
			return '$1'
	}
}

/** Values for a spot with no value node yet, replacing an unquoted word if one was typed. */
function valuesAt(
	typeDef: core.DeepReadonly<mcdoc.McdocType>,
	range: core.RangeLike,
	ctx: core.CompleterContext,
	unquotable: Unquotable,
): core.CompletionItem[] {
	const word = bareWordAt(ctx)
	const items = getValues(typeDef, word ?? range, ctx, unquotable)
	return word ? items.map((item) => ({ ...item, filterText: item.label })) : items
}

/** `node`'s range, cut at the cursor when an unclosed string runs onto later lines. */
function stringRange(node: core.DeepReadonly<JsonStringNode>, ctx: core.CompleterContext) {
	const text = ctx.doc.getText().slice(node.range.start, node.range.end)
	return text.includes('\n') ? core.Range.create(node.range.start, ctx.offset) : node.range
}

/**
 * The unquoted word that ends at the cursor, if any. JSON's parser skips such a word,
 * so completions that replace it need its range.
 */
function bareWordAt(ctx: core.CompleterContext): core.Range | undefined {
	const text = ctx.doc.getText()
	const word = /(?<!["\w.:/-])[A-Za-z_][\w.:/-]*$/.exec(
		text.slice(Math.max(0, ctx.offset - 256), ctx.offset),
	)
	return word ? core.Range.create(ctx.offset - word[0].length, ctx.offset) : undefined
}

const primitive: core.Completer<JsonPrimitiveNode> = (node, ctx) => {
	const insideRange = core.Range.contains(node, ctx.offset, true)
	// Core's string completer only knows parsed values like ids; enum strings have none.
	// A string the user opened with a quote stays quoted.
	const unquotable = node.type === 'json:string' && node.quote ? undefined : unquotableOf(node)
	if (node.type === 'json:string' && insideRange && node.typeDef && !node.children?.length) {
		const values = getValues(node.typeDef, stringRange(node, ctx), ctx, unquotable)
		if (values.length) {
			return values
		}
	}
	if (node.type === 'json:string' && insideRange) {
		// Delegate to core's string completer for the `\N{…}` named-Unicode
		// escape completion. Works whether or not the json:string has a child
		// string-parser result.
		return core.completer.string(node, ctx)
	}
	if (!node.typeDef) {
		return []
	}
	return getValues(node.typeDef, insideRange ? node : ctx.offset, ctx, unquotable)
}

type Unquotable = core.StringOptions['unquotable']

/** The {@link JsonObjectNode.unquotable} setting of the object or array `node` sits in. */
function unquotableOf(node: core.DeepReadonly<core.AstNode>): Unquotable {
	for (let n: core.DeepReadonly<core.AstNode> | undefined = node; n; n = n.parent) {
		if (n.type === 'json:object' || n.type === 'json:array') {
			return (n as JsonObjectNode | JsonArrayNode).unquotable
		}
	}
	return undefined
}

/** Whether `text` may go unquoted under `unquotable` and still read back as a string. */
function canBeUnquoted(text: string, unquotable: Unquotable): boolean {
	if (!unquotable) {
		return false
	}
	if (!text) {
		return !!unquotable.allowEmpty
	}
	// Text that could read as a number, a boolean or `null` needs its quotes.
	return !/^(?:[-+.0-9]|(?:true|false|null)$)/.test(text)
		&& [...text].every((c) => core.isAllowedCharacter(c, unquotable))
}

function quoted(text: string, quote: boolean): string {
	return quote ? `"${text}"` : text
}

/** String values go unquoted where `unquotable` allows it. */
function getValues(
	typeDef: core.DeepReadonly<mcdoc.McdocType>,
	range: core.RangeLike,
	ctx: core.CompleterContext,
	unquotable?: Unquotable,
): core.CompletionItem[] {
	return mcdoc.runtime.completer.getValues(typeDef, ctx)
		.map((
			{ value, labelSuffix, detail, documentation, kind, completionKind, insertText, sortText },
		) => {
			const quoteIt = kind === 'string' && !canBeUnquoted(value, unquotable)
			return core.CompletionItem.create(value, range, {
				kind: completionKind ?? core.CompletionKind.Value,
				labelSuffix,
				detail,
				documentation,
				filterText: quoted(value, quoteIt),
				insertText: quoted(insertText ?? value, quoteIt),
				sortText,
				replacesRange: true,
			})
		})
}

export function register(meta: core.MetaRegistry): void {
	meta.registerCompleter('json:array', array)
	meta.registerCompleter('json:boolean', primitive)
	meta.registerCompleter('json:number', primitive)
	meta.registerCompleter('json:null', primitive)
	meta.registerCompleter('json:object', object)
	meta.registerCompleter('json:string', primitive)
}
