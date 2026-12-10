/*
 * The keys Utility resolves inside `%(…)`, from `PlaceholderEngine` (`createBuiltins` and
 * `resolveDynamic`, plus `TwitchManager.resolvePlaceholder`).
 */

/** What a key expands to, which decides the stand-in used while parsing the rest of the command. */
export type ValueKind = 'int' | 'float' | 'bool' | 'uuid' | 'id' | 'word' | 'text' | 'any'

export interface KeyInfo {
	value: ValueKind
	/** Set when the key resolves, but not the way the name suggests. */
	quirk?: 'always-zero'
}

const Exact: Record<ValueKind, string[]> = {
	int: [
		'entity_block_x',
		'entity_block_y',
		'entity_block_z',
		'uuid_hash',
		'player_count',
		'target_block_x',
		'target_block_y',
		'target_block_z',
		'hit_block_x',
		'hit_block_y',
		'hit_block_z',
		'break_x',
		'break_y',
		'break_z',
		'duration',
		'gametime',
		'random_tick_speed',
		'loop',
	],
	float: [
		'entity_x',
		'entity_y',
		'entity_z',
		'entity_yaw',
		'entity_pitch',
		'distance',
		'target_entity_x',
		'target_entity_y',
		'target_entity_z',
		'cursor_x',
		'cursor_y',
	],
	bool: [],
	uuid: ['entity_uuid', 'player_uuid', 'target_entity_uuid'],
	id: [
		'entity_id',
		'entity_namespace',
		'entity_namespaceless',
		'block_id',
		'hit_block',
		'target_block_id',
		'random_block_id',
		'random_item_id',
		'slot_local',
		'slot-namespaceless_local',
	],
	word: [
		'entity_name',
		'player_name',
		'nickname',
		'attacker',
		'attacked',
		'target_entity_name',
		'team_id',
		'team_name',
		'team_color',
		'rank_id',
		'rank_name',
		'rank_color',
	],
	text: [
		'message',
		'voicechat.word',
		'voicechat.sentence',
		'target_limb',
		'random_block_name',
		'random_item_name',
	],
	any: ['player_id', 'blockstates', 'target_blockstates'],
}

const ExactKinds = new Map<string, ValueKind>(
	(Object.entries(Exact) as [ValueKind, string[]][]).flatMap(([kind, keys]) =>
		keys.map((key): [string, ValueKind] => [key, kind])
	),
)

/** Keys that are only valid with a count, so `%(twitch_chat_count)` doesn't resolve. */
const TwitchColon = [
	'twitch_chat_count',
	'twitch_chatter_count',
	'twitch_viewer_count',
	'twitch_chatter_name',
	'twitch_viewer_name',
]

const TwitchExact: Record<string, ValueKind> = {
	twitch_username: 'word',
	twitch_message: 'text',
	twitch_username_latest: 'word',
	twitch_message_latest: 'text',
}

const TwitchPrefixes: Record<string, ValueKind> = {
	'twitch_username_up:': 'word',
	'twitch_username_down:': 'word',
	'twitch_message_up:': 'text',
	'twitch_message_down:': 'text',
	'twitch_chat_count:': 'int',
	'twitch_chatter_count:': 'int',
	'twitch_viewer_count:': 'int',
	'twitch_chatter_name:': 'word',
	'twitch_viewer_name:': 'word',
}

/** Keys that take their argument after a `:` or `.`; the value is what they expand to. */
const Prefixed: [prefix: string, value: ValueKind][] = [
	['score:', 'int'],
	['scoreboard_list:', 'any'],
	['timer:', 'text'],
	['stopwatch:', 'text'],
	['stopwatch_seconds:', 'float'],
	['stopwatch_ticks:', 'int'],
	['stopwatch_days:', 'float'],
	['lowercase:', 'text'],
	['uppercase:', 'text'],
	['remove:', 'text'],
	['replace:', 'text'],
	['replace_list:', 'text'],
	['translate:', 'text'],
	['registry:', 'any'],
	['isolate_registry:', 'any'],
	['isolate_block:', 'any'],
	['isolate_item:', 'any'],
	['isolate_entity:', 'any'],
	['item:', 'any'],
	['nbt.', 'any'],
	['entity_nbt.', 'any'],
	['key.', 'text'],
	['name.key.', 'text'],
	['random_list=', 'text'],
	['random_limited=', 'int'],
	['random=', 'float'],
	['locate_x:', 'int'],
	['locate_y:', 'int'],
	['locate_z:', 'int'],
]

const VariableKinds: Record<string, ValueKind> = {
	float: 'float',
	int: 'int',
	bool: 'bool',
	string: 'text',
}

const Patterns: [RegExp, ValueKind][] = [
	[/^(?:target_)?blockstates\.[A-Za-z0-9_]+$/, 'any'],
	[
		/^slot(?:-namespaceless)?_(?:weapon\.(?:mainhand|offhand)|armor\.(?:head|chest|legs|feet))$/,
		'id',
	],
	[/^slot(?:-namespaceless)?_container\.\d+$/, 'id'],
	[/^cursor_[xy]\{[^}]*\}$/, 'float'],
]

const Variable = /^(?:(global|entity)\.)?(float|int|bool|string)\.(.+)$/

export type VariableScope = 'global' | 'entity'

export const VariableCategoryPrefix = 'utility/variable/'

/** The symbol category of the variables in a scope. */
export function variableCategory(scope: VariableScope): string {
	return VariableCategoryPrefix + scope
}

export interface VariableKey {
	scope: VariableScope
	valueType: 'float' | 'int' | 'bool' | 'string'
	/** The variable's name, which starts at `key[nameStart]`. */
	name: string
	nameStart: number
}

/**
 * `global.int.score`, `entity.float.mana` or the entity shorthand `string.owner`. Dotted names are
 * paths into variable trees, which aren't variables of their own.
 */
export function parseVariableKey(key: string): VariableKey | undefined {
	const match = Variable.exec(key)
	if (!match || !/^[\w+-]+$/.test(match[3])) {
		return undefined
	}
	return {
		scope: (match[1] as VariableScope | undefined) ?? 'entity',
		valueType: match[2] as VariableKey['valueType'],
		name: match[3],
		nameStart: key.length - match[3].length,
	}
}

/**
 * What `%(key)` is, or `undefined` if Utility wouldn't resolve it. Keys that contain a nested
 * placeholder are accepted as `any`, since their final value isn't known.
 */
export function classifyKey(key: string): KeyInfo | undefined {
	const exact = ExactKinds.get(key) ?? TwitchExact[key]
	if (exact) {
		return { value: exact }
	}
	for (const [pattern, value] of Patterns) {
		if (pattern.test(key)) {
			return { value }
		}
	}
	const variable = Variable.exec(key)
	if (variable) {
		return { value: VariableKinds[variable[2]] }
	}
	for (const [prefix, value] of Object.entries(TwitchPrefixes)) {
		if (key.startsWith(prefix)) {
			return { value }
		}
	}
	if (key.startsWith('custom_model_data:') && key.length > 'custom_model_data:'.length) {
		return { value: 'int', quirk: 'always-zero' }
	}
	if (key.startsWith('repeat{')) {
		return { value: 'text' }
	}
	for (const [prefix, value] of Prefixed) {
		if (key.startsWith(prefix) && (key.length > prefix.length || prefix.endsWith('='))) {
			return { value }
		}
	}
	return undefined
}

/** Whether `key` is a Twitch count/name key that is missing the `:` Utility's lookup needs. */
export function missingTwitchColon(key: string): boolean {
	return TwitchColon.includes(key)
}

/** Keys that only mean something after a selector: `%@e[type=pig](mob_count)`. */
export function isSelectorOnlyKey(key: string): boolean {
	return key === 'mob_count'
}

/** What completion offers after `%(`: complete keys, then prefixes that need an argument. */
export const KeyCompletions: readonly string[] = [
	...ExactKinds.keys(),
	...Object.keys(TwitchExact),
	'blockstates.',
	'target_blockstates.',
	'slot_weapon.mainhand',
	'slot_weapon.offhand',
	'slot_armor.head',
	'slot_armor.chest',
	'slot_armor.legs',
	'slot_armor.feet',
	'slot_container.',
	'global.int.',
	'global.float.',
	'global.bool.',
	'global.string.',
	'entity.int.',
	'entity.float.',
	'entity.bool.',
	'entity.string.',
	'int.',
	'float.',
	'bool.',
	'string.',
	'cursor_x',
	'cursor_y',
	...Prefixed.map(([prefix]) => prefix),
	...Object.keys(TwitchPrefixes),
	'repeat{',
]

/** Keys offered after `%@sel(`. */
export const SelectorKeyCompletions: readonly string[] = ['mob_count', ...KeyCompletions]

/** The stand-in text for a value of this kind, which is valid wherever one would be. */
export function dummyFor(kind: ValueKind): string {
	switch (kind) {
		case 'int':
		case 'float':
			return '1'
		case 'bool':
			return 'true'
		case 'uuid':
			return '00000000-0000-0000-0000-000000000001'
		case 'id':
			return 'minecraft:stone'
		case 'word':
			return 'a'
		default:
			return 'text'
	}
}
