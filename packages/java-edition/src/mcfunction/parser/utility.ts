import * as core from '@spyglassmc/core'
import { localeQuote, localize } from '@spyglassmc/locales'
import type * as mcf from '@spyglassmc/mcfunction'
import { TimeNode } from '../node/index.js'
import { UtilityVariableNode } from '../utilityVariable.js'
import { entity, vector } from './argument.js'
import { placeholderTemplate } from './placeholder.js'
import { blockSelector } from './utilityBlockSelector.js'
import type { Vanilla } from './utilityShared.js'
import {
	floatPattern,
	notLessThan,
	poolLiteral,
	rangeOf,
	stopBeforeTopLevelComma,
	withTextPlaceholder,
	withVectorPlaceholders,
} from './utilityShared.js'

/*
 * Parsers for the argument types Utility registers (`utility:*`), ported from
 * `com.clouserstudios.utility.commands.argument`. Vanilla parsers are reached through the
 * `Vanilla` getter and never modified.
 */

interface EnumSpec {
	values: string[]
	/** Spellings that are accepted but not suggested. */
	aliases?: string[]
	ignoreCase?: boolean
}

const Directions = ['all', 'left', 'right', 'forward', 'backward']

/** Utility's easing names: `ease_in_quadratic` is also accepted as `easeinquad` and the like. */
const Easings = (() => {
	const values = ['linear', 'smooth']
	const aliases: string[] = []
	for (const kind of ['elastic', 'bounce', 'back']) {
		for (const dir of ['in', 'out', 'in_out']) {
			// Java has no `bounce_in_out`; `elastic`/`bounce` alone mean `_out`.
			if (kind === 'bounce' && dir === 'in_out') {
				continue
			}
			values.push(`${kind}_${dir}`)
			aliases.push(`${kind}${dir.replace('_', '')}`)
		}
	}
	aliases.push('elastic', 'bounce')
	for (
		const [short, long] of [['quad', 'quadratic'], ['cubic', 'cubic'], ['quart', 'quartic'], [
			'quint',
			'quintic',
		]]
	) {
		for (const dir of ['in', 'out', 'in_out']) {
			values.push(`ease_${dir}_${long}`)
			for (const name of new Set([short, long])) {
				aliases.push(`ease${dir.replace('_', '')}${name}`, `ease_${dir}_${name}`)
			}
		}
	}
	return { values, aliases }
})()

const Enums: Record<string, EnumSpec> = {
	'utility:template_anchor': {
		values: [
			'top_left',
			'top',
			'top_right',
			'right',
			'bottom_right',
			'bottom',
			'bottom_left',
			'left',
			'center',
		],
	},
	'utility:template_axis': { values: ['x', 'y', 'z'] },
	'utility:template_beam_edit_option': {
		values: ['a1', 'a2', 'texture', 'scroll', 'width', 'model', 'size', 'stretch', 'particle'],
	},
	'utility:template_blend_mode': { values: ['translucent', 'additive', 'glint', 'crumbling'] },
	'utility:template_bool_reset': { values: ['true', 'false', 'reset'] },
	'utility:template_cameracommandarg': {
		values: [
			'all',
			'cameraClip',
			'showHand',
			'interpolation',
			'lockAxis',
			'limitAxis',
			'position',
			'freeMouse',
			'freeCursor',
			'relativeRot',
			'renderChunks',
			'roll',
			'lockOn',
			'rotation',
			'limitPos',
			'isometric',
		],
	},
	// Vanilla's `Direction`, which is not Utility's.
	'utility:template_cardinal_direction': {
		values: ['all', 'down', 'up', 'north', 'south', 'west', 'east'],
	},
	'utility:template_direction': { values: Directions },
	'utility:template_direction_noall': { values: Directions.slice(1) },
	'utility:template_easing': { ...Easings, ignoreCase: true },
	'utility:template_explosion_source_type': {
		values: ['none', 'block', 'mob', 'tnt', 'trigger'],
	},
	'utility:template_fall_damage_mode': {
		values: ['true', 'false', 'gamerule'],
		ignoreCase: true,
	},
	'utility:template_fall_damage_or_reset': {
		values: ['true', 'false', 'gamerule', 'reset'],
		ignoreCase: true,
	},
	'utility:template_icon_kind': { values: ['16x', '32x', 'macos'], ignoreCase: true },
	'utility:template_icon_kind_or_all': {
		values: ['16x', '32x', 'macos', 'all'],
		ignoreCase: true,
	},
	'utility:template_item_type': {
		values: ['generic', 'tool', 'shield', 'potion', 'music_disc', 'enchanted_book'],
	},
	'utility:template_lock': { values: ['default', 'locked', 'unlocked'] },
	'utility:template_loopmode': { values: ['loop', 'hold', 'once'] },
	'utility:template_margin_type': {
		values: ['all', 'top', 'bottom', 'left', 'right', 'vertical', 'horizontal'],
	},
	'utility:template_none_or_all': { values: ['NONE', 'ALL'] },
	'utility:template_openclose': { values: ['open', 'close'] },
	'utility:template_operation': { values: ['set', 'add', 'remove', 'multiply', 'divide'] },
	'utility:template_operation_mode': { values: ['variable', 'scoreboard'] },
	'utility:template_perspective': { values: ['first', 'back', 'front', 'cycle'] },
	'utility:template_scaleclamp': { values: ['min', 'max', 'static', 'unset'] },
	'utility:template_set_add_or_remove': { values: ['set', 'add', 'remove'] },
	'utility:template_textalign': { values: ['left', 'center', 'right'] },
}

const OperationSymbols = ['+=', '-=', '*=', '/=', '%=', '=', '>', '<', '><']

const OtherPools: Record<string, string[]> = {
	'utility:template_delayed_char': ['space'],
	'utility:template_offset_vec3': ['~ ~ ~ ^ ^ ^'],
	'utility:template_opacity': ['0', '64', '128', '192', '255', '0%', '25%', '50%', '75%', '100%'],
	'utility:template_advancedcolor': core.Color.ColorNames,
	'utility:template_operation_symbol': OperationSymbols,
	'utility:template_time_or_infinite': ['infinite'],
	'utility:template_uv': ['FULL'],
}

/** The values to suggest for a Utility argument type that takes one of a fixed set of words. */
export function getUtilityPool(type: string): string[] | undefined {
	return Enums[type]?.values ?? OtherPools[type]
}

const Opacity: core.InfallibleParser<core.IntegerNode> = (src, ctx) => {
	const ans = core.integer({ pattern: /^\d+$/ })(src, ctx)
	const percent = src.trySkip('%')
	const max = percent ? 100 : 255
	if (ans.value > max) {
		ctx.err.report(localize('expected', localize('number.between', 0, max)), ans.range)
	}
	if (percent) {
		ans.range = core.Range.create(ans.range.start, src)
	}
	return ans
}

/** A number and its optional unit, which are the children. */
export interface QuantityNode extends core.SequenceNode {
	type: 'mcfunction:utility_quantity'
	/** The units that can follow the number. */
	units: string[]
}

const Float = core.float({ pattern: floatPattern })

/**
 * A number followed by an optional unit: `10kmh`, `25%`. `placeholders` lets Utility's
 * `%{text component}%` stand in for the number.
 */
function quantity(units: string[], placeholders?: Vanilla): core.Parser<QuantityNode> {
	const unit = poolLiteral(units, { allowEmpty: true })
	const number = placeholders ? withTextPlaceholder(Float, placeholders) : Float
	return (src, ctx) => {
		const ans: QuantityNode = {
			type: 'mcfunction:utility_quantity',
			range: core.Range.create(src),
			units,
			children: [number(src, ctx) as core.AstNode],
		}
		if (src.canReadInLine() && !core.Source.isWhitespace(src.peek())) {
			ans.children.push(unit(src, ctx))
		}
		ans.range.end = src.cursor
		return ans
	}
}

function timeTicks(node: TimeNode): number {
	return Math.round(node.value * (TimeNode.UnitToTicks.get(node.unit ?? '') ?? 1))
}

function signedTime(vanilla: Vanilla): core.Parser {
	const time = vanilla('minecraft:time', { min: 0 })
	return (src, ctx) => {
		const start = src.cursor
		const negative = src.trySkip('-')
		const ans = time(src, ctx)
		if (negative && ans !== core.Failure && ans.type === 'mcfunction:time') {
			;(ans as TimeNode).value *= -1
			ans.range = core.Range.create(start, src)
		}
		return ans
	}
}

function timeOrInfinite(vanilla: Vanilla): core.Parser {
	const infinite = poolLiteral(['infinite'], { ignoreCase: true })
	const time = vanilla('minecraft:time', { min: 0 })
	return (src, ctx) =>
		src.peek(8).toLowerCase() === 'infinite' ? infinite(src, ctx) : time(src, ctx)
}

function timeRange(vanilla: Vanilla): core.Parser {
	const time = core.stopBefore(
		vanilla('minecraft:time', { min: 0 }) as core.InfallibleParser,
		'..',
	)
	return rangeOf<TimeNode>('mcfunction:utility_time_range', {
		item: time as core.Parser<TimeNode>,
		isItem: (node): node is TimeNode => node.type === 'mcfunction:time',
		openEnded: false,
		validate: (values, range, ctx) => {
			if (values.length === 2 && timeTicks(values[0]) > timeTicks(values[1])) {
				ctx.err.report(
					localize('mcfunction.parser.range.min>max', values[0].value, values[1].value),
					range,
				)
			}
		},
	})
}

const HealthSpec: core.Parser = rangeOf<QuantityNode>('mcfunction:utility_health_spec', {
	item: core.stopBefore(quantity(['%']), '..') as core.Parser<QuantityNode>,
	isItem: (node): node is QuantityNode => node.type === 'mcfunction:utility_quantity',
	openEnded: true,
})

const Color: core.Parser<core.LiteralNode> = (src, ctx) => {
	const pool = core.Color.ColorNames
	const ans: core.LiteralNode = {
		type: 'literal',
		range: core.Range.create(src),
		options: { pool, colorTokenType: 'keyword' },
		value: src.readUntil(...core.Whitespaces),
	}
	ans.range.end = src.cursor
	if (!pool.includes(ans.value) && !/^#[0-9a-fA-F]{6}$/.test(ans.value)) {
		ctx.err.report(localize('mcfunction.parser.utility.color'), ans.range)
	}
	return ans
}

/** A world vector then a local one: `~ ~ ~ ^ ^ ^`. Java only lets the local part go if the input ends. */
const OffsetVec3: core.Parser = (src, ctx) => {
	const ans: core.SequenceNode = {
		type: 'mcfunction:utility_offset_vec3',
		range: core.Range.create(src),
		children: [],
	}
	const world = vector({ dimension: 3, noLocal: true })(src, ctx)
	ans.children.push(world)
	if (src.peek() === ' ' && src.peek(1, 1) === '^') {
		src.skip()
		ans.children.push(vector({ dimension: 3 })(src, ctx))
	} else if (src.canReadInLine() && src.peek() === ' ' && src.peek(1, 1) !== '') {
		ctx.err.report(
			localize('expected', localeQuote('^')),
			core.Range.create(src.cursor + 1, src.cursor + 1),
		)
	}
	ans.range.end = src.cursor
	return ans
}

/** `FULL` or four floats. */
const Uv: core.Parser = (src, ctx) => {
	const ans: core.SequenceNode = {
		type: 'mcfunction:utility_uv',
		range: core.Range.create(src),
		children: [],
	}
	if (src.peek(4) === 'FULL') {
		ans.children.push(poolLiteral(['FULL'])(src, ctx))
	} else {
		fourNumbers(ans, src, ctx, Float)
	}
	ans.range.end = src.cursor
	return ans
}

const PaintUv: core.Parser = (src, ctx) => {
	const ans: core.SequenceNode = {
		type: 'mcfunction:utility_paint_uv',
		range: core.Range.create(src),
		children: [],
	}
	const mins = [0, 0, 1, 1]
	fourNumbers(ans, src, ctx, core.integer({ pattern: /^-?\d+$/ }), mins)
	ans.range.end = src.cursor
	return ans
}

function fourNumbers(
	ans: core.SequenceNode,
	src: core.Source,
	ctx: core.ParserContext,
	number: core.InfallibleParser<core.FloatNode | core.IntegerNode>,
	mins?: number[],
) {
	for (let i = 0; i < 4; i++) {
		if (i > 0) {
			if (src.peek() !== ' ') {
				ctx.err.report(localize('expected', localeQuote(' ')), src)
				return
			}
			src.skip()
		}
		const node = number(src, ctx)
		if (mins && !notLessThan(node, mins[i])) {
			ctx.err.report(
				localize('mcfunction.parser.range.min>max', mins[i], node.value),
				node.range,
			)
		}
		ans.children.push(node)
	}
}

/** `(command)`, with nested parentheses. */
const CommandInParentheses: core.Parser<core.StringNode> = (src, ctx) => {
	const start = src.cursor
	const ans: core.StringNode = {
		type: 'string',
		range: core.Range.create(src),
		options: { unquotable: {} },
		value: '',
		valueMap: [],
	}
	if (!src.trySkip('(')) {
		ctx.err.report(localize('expected', localeQuote('(')), core.Range.create(src, src.cursor + 1))
		return ans
	}
	let depth = 1
	while (src.canReadInLine() && depth > 0) {
		const c = src.read()
		depth += c === '(' ? 1 : c === ')' ? -1 : 0
	}
	if (depth > 0) {
		ctx.err.report(localize('expected', localeQuote(')')), core.Range.create(src, src.cursor))
	}
	ans.value = src.slice(core.Range.create(start, src))
	ans.range.end = src.cursor
	return ans
}

/** One character, `space`, or a quoted single character. */
const DelayedChar: core.Parser = (src, ctx) => {
	const quoted = src.peek() === '"'
	const ans = quoted ? core.brigadierString(src, ctx) : Word(src, ctx)
	if (
		quoted
			? [...ans.value].length !== 1
			: ans.value.toLowerCase() !== 'space' && [...ans.value].length !== 1
	) {
		ctx.err.report(localize('mcfunction.parser.utility.single-char'), ans.range)
	}
	return ans
}

const OperationSymbol: core.Parser = (src, ctx) => {
	if (src.peek() === '"') {
		return core.brigadierString(src, ctx)
	}
	return poolLiteral(OperationSymbols)(src, ctx)
}

const BlockFilter: core.Parser = (src, ctx) => {
	const ans: core.SequenceNode = {
		type: 'mcfunction:utility_block_filter',
		range: core.Range.create(src),
		children: [],
	}
	src.trySkip('!')
	ans.children.push(core.resourceLocation({ category: 'block', allowTag: true })(src, ctx))
	ans.range.end = src.cursor
	return ans
}

const Word = core.string({ unquotable: { blockList: new Set(core.Whitespaces) } })

const UnquotedString: core.Parser = core.string({ unquotable: core.BrigadierUnquotableOption })

const Identifier: core.Parser = core.resourceLocation({ pool: [], allowUnknown: true })

type UtilityParser = (vanilla: Vanilla) => core.Parser

const Parsers: Record<string, UtilityParser> = {
	'utility:block_selector_multiple': (vanilla) => blockSelector(vanilla, false),
	'utility:block_selector_single': (vanilla) => blockSelector(vanilla, true),
	'utility:setblock_position': (vanilla) => vanilla('minecraft:block_pos'),
	'utility:setblock_state': (vanilla) => {
		const state = stopBeforeTopLevelComma(vanilla('minecraft:block_state'))
		const next = (src: core.Source, ctx: core.ParserContext, ans: core.SequenceNode) => {
			const node = state(src, ctx)
			if (node === core.Failure) {
				ctx.err.report(
					localize('expected', localize('resource-location')),
					core.Range.create(src, src.cursor),
				)
			} else {
				ans.children.push(node as core.AstNode)
			}
		}
		return (src, ctx) => {
			const ans: core.SequenceNode = {
				type: 'mcfunction:utility_block_state_list',
				range: core.Range.create(src),
				children: [],
			}
			next(src, ctx, ans)
			while (src.trySkip(',')) {
				next(src, ctx, ans)
			}
			ans.range.end = src.cursor
			return ans
		}
	},
	'utility:template_1d_rot': (vanilla) =>
		withTextPlaceholder(vanilla('minecraft:angle') as core.InfallibleParser, vanilla),
	'utility:template_advancedcolor': () => Color,
	'utility:template_block_filter': () => BlockFilter,
	'utility:template_cem_path': () => Identifier,
	'utility:template_command': () => CommandInParentheses,
	'utility:template_delayed_char': () => DelayedChar,
	'utility:template_health_spec': () => HealthSpec,
	'utility:template_morph_animation': () => Identifier,
	'utility:template_offset_vec3': () => OffsetVec3,
	'utility:template_opacity': () => Opacity,
	'utility:template_operation_symbol': () => OperationSymbol,
	'utility:template_option': () => Identifier,
	'utility:template_pack_path': () => Word,
	'utility:template_paint_uv': () => PaintUv,
	'utility:template_proportion': (vanilla) => quantity(['%'], vanilla),
	'utility:template_radians': (vanilla) => quantity(['deg', 'rad'], vanilla),
	'utility:template_recording': () => UnquotedString,
	'utility:template_roll': (vanilla) => vanilla('minecraft:angle'),
	'utility:template_scene': () => UnquotedString,
	'utility:template_signed_time': signedTime,
	'utility:template_texturepath': () => Identifier,
	'utility:template_time_or_infinite': timeOrInfinite,
	'utility:template_time_range': timeRange,
	'utility:template_url': () => Word,
	'utility:template_uv': () => Uv,
	'utility:template_velocity': (vanilla) => quantity(['mph', 'kmh', 'bps', 'bpt'], vanilla),
}

/** The name of a global or entity variable, which `variable … add` defines and everything else uses. */
function variableName(properties: Record<string, unknown>): core.Parser {
	const scope = properties['scope'] === 'global' ? 'global' : 'entity'
	const valueType = String(properties['value_type'])
	const define = !!properties['define']
	return core.failOnEmpty((src) => {
		const start = src.cursor
		const value = src.readUntil(...core.Whitespaces)
		return UtilityVariableNode.create(
			core.Range.create(start, src.cursor),
			scope,
			valueType,
			value,
			define,
		)
	})
}

/** Vanilla argument types Utility lets take `%{text component}%` instead of their value. */
const PlaceholderTypes = new Set([
	'minecraft:double',
	'minecraft:float',
	'minecraft:integer',
	'minecraft:item_stack',
	'minecraft:nbt_compound_tag',
	'minecraft:time',
])

/** Vanilla vector types, where each coordinate can be a `%{text component}%`. */
const VectorTypes = new Map([
	['minecraft:block_pos', 3],
	['minecraft:column_pos', 2],
	['minecraft:rotation', 2],
	['minecraft:vec2', 2],
	['minecraft:vec3', 3],
])

/**
 * Wraps `base` so it also understands Utility's argument types and `%{text component}%` in place
 * of vanilla values. Everything else is `base` untouched.
 */
export function withUtility(base: mcf.ArgumentParserGetter): mcf.ArgumentParserGetter {
	const vanilla: Vanilla = (type, properties = {}) =>
		getter({ type: 'argument', argument: { type, ...properties } } as mcf.ArgumentTreeNode, [])!
	const wrap = (parser: core.Parser): core.Parser =>
		core.failOnEmpty(core.stopBefore(parser as core.InfallibleParser, '\r', '\n'))

	const getter: mcf.ArgumentParserGetter = (treeNode, prevNodes) => {
		const type = treeNode.argument.type
		if (type === 'utility:placeholder_template') {
			return placeholderTemplate(getter, vanilla)
		}
		if (type === 'utility:variable_name') {
			return variableName(treeNode.argument)
		}
		if (type.startsWith('utility:')) {
			const enumSpec = Enums[type]
			if (enumSpec) {
				return wrap(poolLiteral(enumSpec.values, enumSpec))
			}
			return Parsers[type] && wrap(Parsers[type](vanilla))
		}
		if (type === 'minecraft:entity' && treeNode.argument['players_only']) {
			return wrap(
				entity(treeNode.argument['single_result'] ? 'single' : 'multiple', 'players', true),
			)
		}
		const parser = base(treeNode, prevNodes)
		if (!parser) {
			return undefined
		}
		if (PlaceholderTypes.has(type)) {
			return withTextPlaceholder(parser, vanilla)
		}
		if (type === 'minecraft:block_pos') {
			const pos = withVectorPlaceholders(parser, 3, vanilla)
			const selector = wrap(blockSelector(vanilla, true, false))
			return (src, ctx) => src.peek(2) === '@b' ? selector(src, ctx) : pos(src, ctx)
		}
		const dimension = VectorTypes.get(type)
		return dimension ? withVectorPlaceholders(parser, dimension, vanilla) : parser
	}
	return getter
}
