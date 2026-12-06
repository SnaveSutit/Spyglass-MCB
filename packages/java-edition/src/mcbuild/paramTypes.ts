import * as core from '@spyglassmc/core'
import { localeQuote, localize } from '@spyglassmc/locales'
import type * as mcf from '@spyglassmc/mcfunction'
import { argument } from '../mcfunction/parser/index.js'

/** Short names for Brigadier types, which aren't `minecraft:` ones. */
const BrigadierTypes: Record<string, mcf.ArgumentTreeData> = {
	bool: { type: 'minecraft:bool' },
	double: { type: 'minecraft:double' },
	float: { type: 'minecraft:float' },
	int: { type: 'minecraft:integer' },
	integer: { type: 'minecraft:integer' },
	long: { type: 'minecraft:long' },
	string: { type: 'minecraft:quoted_string' },
	word: { type: 'minecraft:word' },
}

/** Types that take a registry: `{resource:item}`. */
const RegistryTypes = new Set([
	'resource',
	'resource_key',
	'resource_or_tag',
	'resource_or_tag_key',
	'resource_selector',
])

/** Properties the parser needs, for types that have no sensible bare form otherwise. */
const DefaultProperties: Record<string, Record<string, unknown>> = {
	entity: { single_result: false, players_only: false },
	score_holder: { multiple: true, usageType: 'reference' },
}

/**
 * The parser for a `{Type}` in a template `@param`: a Minecraft command argument type by its short
 * name (`entity`, `vec3`, `int`), `{resource:item}` for registry-backed ones, or one of Utility's by
 * its full id (`utility:template_easing`). `undefined` if unknown.
 */
export function paramTypeParser(type: string): core.Parser | undefined {
	const [name, registry] = type.split(':', 2)
	let data: mcf.ArgumentTreeData
	if (BrigadierTypes[type]) {
		data = BrigadierTypes[type]
	} else if (name === 'utility') {
		data = { type }
	} else if (RegistryTypes.has(name) && registry) {
		data = { type: `minecraft:${name}`, registry: core.ResourceLocation.lengthen(registry) }
	} else if (registry === undefined && !RegistryTypes.has(name)) {
		data = { type: `minecraft:${name}`, ...DefaultProperties[name] }
	} else {
		return undefined
	}
	try {
		return argument({ type: 'argument', argument: data }, [])
	} catch {
		return undefined
	}
}

/** The first problem parsing `text` as `type`: an error message, or `undefined` if it's valid. */
export function checkParamType(
	text: string,
	parser: core.Parser,
	ctx: core.CheckerContext,
): string | undefined {
	const src = new core.Source(text)
	const parserCtx: core.ParserContext = { ...ctx, err: new core.ErrorReporter() }
	const result = parser(src, parserCtx)
	const error = parserCtx.err.errors[0]?.message
	if (result === core.Failure || error) {
		return error ?? localize('expected', localeQuote(text))
	}
	if (src.canRead()) {
		return localize('mcfunction.parser.trailing', localeQuote(src.readRemaining()))
	}
	return undefined
}
