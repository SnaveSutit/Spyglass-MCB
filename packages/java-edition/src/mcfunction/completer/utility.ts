import * as core from '@spyglassmc/core'
import { localeQuote, localize } from '@spyglassmc/locales'
import type * as mcf from '@spyglassmc/mcfunction'
import { getTagValues } from '../../common/index.js'
import { BlockNode } from '../node/index.js'
import { getPlaceholderTree } from '../parser/placeholder.js'
import { getUtilityPool, type QuantityNode } from '../parser/utility.js'
import {
	type BlockSelectorOptionsNode,
	SelectorKeys,
	Sorts,
} from '../parser/utilityBlockSelector.js'
import { UtilityVariableNode } from '../utilityVariable.js'

/** Argument types that complete like a vanilla type. */
const LikeVanilla: Record<string, { type: string; [name: string]: unknown }> = {
	'utility:template_1d_rot': { type: 'minecraft:angle' },
	'utility:template_roll': { type: 'minecraft:angle' },
	'utility:setblock_state': { type: 'minecraft:block_state' },
}

/** `@b` selectors, offered on top of what the vanilla type completes. Every block position takes one. */
const WithBlockSelector: Record<string, { type: string; [name: string]: unknown }> = {
	'utility:block_selector_multiple': {
		type: 'minecraft:entity',
		single_result: false,
		players_only: false,
	},
	'utility:block_selector_single': {
		type: 'minecraft:entity',
		single_result: true,
		players_only: false,
	},
	'utility:setblock_position': { type: 'minecraft:block_pos' },
	'minecraft:block_pos': { type: 'minecraft:block_pos' },
}

/** Wraps `base` so Utility's argument types complete too. Everything else is `base` untouched. */
export function withUtilityMockNodes(base: mcf.completer.MockNodesGetter) {
	const getter: mcf.completer.MockNodesGetter = (treeNode, prevNodes, ctx) => {
		const type = treeNode.argument.type
		if (!type.startsWith('utility:') && type !== 'minecraft:block_pos') {
			return base(treeNode, prevNodes, ctx)
		}
		if (type === 'utility:placeholder_template') {
			const commands = Object.keys(getPlaceholderTree()?.children ?? {})
			return core.LiteralNode.mock(ctx.offset, { pool: commands })
		}
		if (type === 'utility:variable_name') {
			const scope = treeNode.argument['scope'] === 'global' ? 'global' : 'entity'
			return UtilityVariableNode.mock(ctx.offset, scope, String(treeNode.argument['value_type']))
		}
		const pool = getUtilityPool(type)
		if (pool) {
			return core.LiteralNode.mock(ctx.offset, { pool })
		}
		if (type === 'utility:template_block_filter') {
			return core.ResourceLocationNode.mock(ctx.offset, { category: 'block', allowTag: true })
		}
		const selector = WithBlockSelector[type]
		if (selector) {
			return [
				...core.Arrayable.toArray(
					base({ type: 'argument', argument: selector }, prevNodes, ctx),
				),
				core.LiteralNode.mock(ctx.offset, { pool: ['@b'] }),
			]
		}
		const like = LikeVanilla[type]
		return like ? base({ type: 'argument', argument: like }, prevNodes, ctx) : []
	}
	return getter
}

const selectorOptions = core.completer.record<
	core.LiteralNode,
	core.AstNode,
	BlockSelectorOptionsNode
>({
	key: (_record, pair, _ctx, range, insertValue, insertComma, existingKeys) =>
		SelectorKeys
			.filter((k) => pair?.key?.value === k || !existingKeys.some((e) => e.value === k))
			.map((k) =>
				core.CompletionItem.create(k, range, {
					kind: core.CompletionKind.Property,
					insertText: new core.InsertTextBuilder()
						.literal(k)
						.if(
							insertValue,
							(b) => (k === 'sort' ? b.literal('=').placeholder(...Sorts) : b.literal('=')),
						)
						.if(insertComma, (b) => b.literal(','))
						.build(),
				})
			),
	value: (record, pair, ctx, range) => {
		const value = pair.value
		switch (pair.key?.value) {
			case 'sort':
				return Sorts.map((v) =>
					core.CompletionItem.create(v, range, { kind: core.CompletionKind.Value })
				)
			case 'collide':
				return ['true', 'false'].map((v) =>
					core.CompletionItem.create(v, range, { kind: core.CompletionKind.Value })
				)
			case 'type':
				return value && core.Range.contains(value, ctx.offset, true)
					? core.completer.dispatch(value, ctx)
					: core.completer.resourceLocation(
						core.ResourceLocationNode.mock(range, { category: 'block', allowTag: true }),
						ctx,
					)
			case 'block_states':
				return (value as core.RecordNode<core.StringNode, core.StringNode> | undefined)
						?.innerRange
					? blockStates(
						record,
						value as core.RecordNode<core.StringNode, core.StringNode>,
						ctx,
					)
					: [core.CompletionItem.create('[', range, { kind: core.CompletionKind.Value })]
			default:
				return []
		}
	},
})

/** The states of the selector's `type` block, or of every block if it has none. */
function blockStates(
	record: core.DeepReadonly<BlockSelectorOptionsNode>,
	node: core.DeepReadonly<core.RecordNode<core.StringNode, core.StringNode>>,
	ctx: core.CompleterContext,
) {
	const type = record.children.find((p) => p.key?.value === 'type')?.value
	const block = type && BlockNode.is(type) ? type : undefined
	const id = block && core.ResourceLocationNode.toString(block.id, 'full')
	const blocks = block && id
		? (block.id.isTag ? getTagValues('tag/block', id, ctx) : [id])
		: Object.keys(ctx.symbols.getVisibleSymbols('block'))
	const states = core.getStates('block', blocks, ctx)

	return core.completer.record<
		core.StringNode,
		core.StringNode,
		core.RecordNode<core.StringNode, core.StringNode>
	>({
		key: (_record, pair, _ctx, range, insertValue, insertComma, existingKeys) =>
			Object.keys(states)
				.filter((k) => pair?.key?.value === k || !existingKeys.some((e) => e.value === k))
				.map((k) =>
					core.CompletionItem.create(k, range, {
						kind: core.CompletionKind.Property,
						detail: localize(
							'mcfunction.completer.block.states.default-value',
							localeQuote(states[k][0]),
						),
						insertText: new core.InsertTextBuilder()
							.literal(k)
							.if(insertValue, (b) => b.literal('=').placeholder(...states[k]))
							.if(insertComma, (b) => b.literal(','))
							.build(),
					})
				),
		value: (_record, pair) =>
			(pair.key ? states[pair.key.value] ?? [] : []).map((v) =>
				core.CompletionItem.create(v, pair.value ?? ctx.offset, {
					kind: core.CompletionKind.Value,
				})
			),
	})(node as core.RecordNode<core.StringNode, core.StringNode>, ctx)
}

/** `[` after `@b`, then the options inside. Core only calls the shallowest completer, so this one does both. */
const blockSelector: core.Completer<core.SequenceNode> = (node, ctx) => {
	const options = node.children[0] as BlockSelectorOptionsNode | undefined
	if (options) {
		return core.Range.contains(options, ctx.offset, true) ? selectorOptions(options, ctx) : []
	}
	return ctx.offset === node.range.end
		? [core.CompletionItem.create('[', ctx.offset, { kind: core.CompletionKind.Value })]
		: []
}

/** The units after a number: `5kmh`, `25%`. */
const quantity: core.Completer<QuantityNode> = (node, ctx) => {
	const [number, unit] = node.children
	const range = unit && core.Range.contains(unit, ctx.offset, true)
		? unit.range
		: !unit && ctx.offset === number.range.end
		? ctx.offset
		: undefined
	return range === undefined
		? []
		: node.units.map((u) =>
			core.CompletionItem.create(u, range, { kind: core.CompletionKind.Unit })
		)
}

/** A block after each `,`, which the vanilla completer can't see since there's no node there yet. */
const blockStateList: core.Completer<core.SequenceNode> = (node, ctx) => {
	const selected = node.children.find((c) => core.Range.contains(c, ctx.offset, true))
	return selected
		? core.completer.dispatch(selected, ctx)
		: core.completer.dispatch(BlockNode.mock(ctx.offset, false), ctx)
}

export function register(meta: core.MetaRegistry) {
	meta.registerCompleter<core.SequenceNode>('mcfunction:utility_block_selector', blockSelector)
	meta.registerCompleter<core.SequenceNode>('mcfunction:utility_block_state_list', blockStateList)
	meta.registerCompleter<QuantityNode>('mcfunction:utility_quantity', quantity)
}
