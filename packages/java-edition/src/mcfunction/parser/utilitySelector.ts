import * as core from '@spyglassmc/core'
import { UtilityVariableNode } from '../utilityVariable.js'

/*
 * The entity selector options Utility adds, from `EntitySelectorOptionsMixin` and
 * `EntitySelectorVariableOptionsMixin`. `bounds` is parsed next to `distance`, since it limits the
 * selector's dimensions.
 */

export const UtilitySelectorKeys = [
	'self',
	'bounds',
	'op',
	'variable',
	'float',
	'int',
	'bool',
	'string',
] as const

interface RangeParsers {
	float: core.Parser
	integer: core.Parser
}

/**
 * A variable name, linked to the entity variable of that type. Dotted names are paths into
 * variable trees, which aren't variables of their own, so they stay plain strings.
 */
function variableKey(valueType: string): core.Parser<core.StringNode | UtilityVariableNode> {
	const string = core.string({
		unquotable: core.BrigadierUnquotableOption,
		colorTokenType: 'property',
	})
	return (src, ctx) => {
		const quoted = src.peek() === '"' || src.peek() === "'"
		const node = string(src, ctx)
		return !quoted && /^[\w+-]*$/.test(node.value)
			? UtilityVariableNode.create(node.range, 'entity', valueType, node.value)
			: node
	}
}

/** `{name=value,…}`, where `name` may be a dotted path. */
function variableMap(valueType: string, value: core.Parser): core.Parser {
	return core.record<core.StringNode, core.AstNode>({
		start: '{',
		pair: {
			key: variableKey(valueType) as core.Parser<core.StringNode>,
			sep: '=',
			value,
			end: ',',
			trailingEnd: true,
		},
		end: '}',
	})
}

/**
 * The value parser for one of Utility's selector options, or `undefined` for any other key.
 * `ranges` are vanilla's range parsers, which aren't exported.
 */
export function utilitySelectorValue(key: string, ranges: RangeParsers): core.Parser | undefined {
	switch (key) {
		case 'self':
		case 'op':
			return core.boolean
		case 'variable':
		case 'float':
			return variableMap('float', ranges.float)
		case 'int':
			return variableMap('int', ranges.integer)
		case 'bool':
			return variableMap('bool', core.boolean)
		case 'string':
			return variableMap('string', core.brigadierString)
		default:
			return undefined
	}
}
