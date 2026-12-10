import * as core from '@spyglassmc/core'
import { localeQuote, localize } from '@spyglassmc/locales'
import type { VariableScope } from './parser/placeholderKeys.js'
import { variableCategory } from './parser/placeholderKeys.js'

/*
 * A global or entity variable of Utility: its name in `variable … add|edit|get|remove`, in
 * `execute if variable`, and in `%(global.int.name)`.
 */

export interface UtilityVariableNode extends core.SymbolBaseNode {
	readonly type: 'mcfunction:utility_variable'
	/** `bool`, `float`, `int` or `string`, as written where the variable is used. */
	valueType: string
}

export namespace UtilityVariableNode {
	export function is(node: core.AstNode | undefined): node is UtilityVariableNode {
		return (node as UtilityVariableNode | undefined)?.type === 'mcfunction:utility_variable'
	}

	/** `define` is for `variable … add`, the only place that says what the variable is. */
	export function create(
		range: core.Range,
		scope: VariableScope,
		valueType: string,
		value: string,
		define = false,
	): UtilityVariableNode {
		return {
			type: 'mcfunction:utility_variable',
			range,
			options: {
				category: variableCategory(scope),
				...(define ? { subcategory: valueType } : {}),
				usageType: define ? 'definition' : 'reference',
			},
			value,
			valueType,
		}
	}

	export function mock(offset: number, scope: VariableScope, valueType?: string) {
		return {
			...create(core.Range.create(offset), scope, valueType ?? '', ''),
			options: { category: variableCategory(scope), subcategory: valueType },
		}
	}
}

/** Like the core symbol binder, but only definitions say what type the variable is. */
const bind: core.SyncBinder<UtilityVariableNode> = (node, ctx) => {
	if (!node.value) {
		return
	}
	ctx.symbols.query(ctx.doc, node.options.category, node.value).enter({
		...(node.options.subcategory ? { data: { subcategory: node.options.subcategory } } : {}),
		usage: { type: node.options.usageType, node },
	})
}

export const bindUtilityVariable = bind

/** Warns about a use that says another type than the variable was added with. */
export const checkUtilityVariable: core.SyncChecker<UtilityVariableNode> = (node, ctx) => {
	const declared = ctx.symbols.lookup(node.options.category, [node.value]).symbol?.subcategory
	if (node.options.usageType === 'reference' && declared && declared !== node.valueType) {
		ctx.err.report(
			localize(
				'mcfunction.checker.utility.variable-type',
				localeQuote(node.value),
				declared,
				node.valueType,
			),
			node,
			core.ErrorSeverity.Warning,
		)
	}
}

/** Offers the variables of the node's scope, of its type if it has one. */
const complete: core.Completer<UtilityVariableNode> = (node, ctx) => {
	const type = node.options.subcategory
	return Object.entries(ctx.symbols.getVisibleSymbols(node.options.category, ctx.doc.uri))
		.filter(([, symbol]) =>
			core.SymbolUtil.isDeclared(symbol) && (!type || symbol.subcategory === type)
		)
		.map(([name]) =>
			core.CompletionItem.create(name, node, { kind: core.CompletionKind.Variable })
		)
}

export function register(meta: core.MetaRegistry): void {
	meta.registerBinder<UtilityVariableNode>('mcfunction:utility_variable', bind)
	meta.registerChecker<UtilityVariableNode>('mcfunction:utility_variable', checkUtilityVariable)
	meta.registerCompleter<UtilityVariableNode>('mcfunction:utility_variable', complete)
	meta.registerColorizer<UtilityVariableNode>(
		'mcfunction:utility_variable',
		(node) => [core.ColorToken.create(node, 'variable')],
	)
}
