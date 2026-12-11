import * as core from '@spyglassmc/core'

/** Utility's `rotate <targets> body <yaw> [smooth]`. */
const RotateBody = {
	type: 'literal',
	children: {
		yaw: {
			type: 'argument',
			argument: { type: 'utility:template_1d_rot' },
			executable: true,
			children: {
				smooth: { type: 'argument', argument: { type: 'minecraft:bool' }, executable: true },
			},
		},
	},
}

/** `/placeholder <template>` and its alias `/%`: a command with placeholders in it. */
const PlaceholderTemplate = {
	type: 'argument',
	argument: { type: 'utility:placeholder_template' },
	executable: true,
}

const GameMasters = {
	type: 'minecraft:require',
	permission: { type: 'minecraft:command_level', level: 'gamemasters' },
}

/** Takes several entities, unlike vanilla's `target`. */
const RotateTargets = {
	type: 'argument',
	argument: { type: 'minecraft:entity', single_result: false, players_only: false },
	children: { body: RotateBody },
}

const ValueTypes = ['bool', 'float', 'int', 'string']

interface TreeNode {
	type?: string
	argument?: Record<string, unknown>
	children?: Record<string, TreeNode>
}

/**
 * Copies `node` with the name arguments of global and entity variables turned into
 * `utility:variable_name`: the argument after a `bool`, `float`, `int` or `string` literal below a
 * `global` or `entity` one. `define` is for `variable <scope> add`, which creates the variable.
 * Item variables and variable trees aren't touched.
 */
function withVariableNames(
	node: TreeNode,
	scope?: string,
	define = false,
	valueType?: string,
	topLevel = true,
): TreeNode {
	const children: Record<string, TreeNode> = {}
	for (const [name, child] of Object.entries(node.children ?? {})) {
		if (
			child.type === 'argument' && valueType && scope
			&& ['name', 'l_path', 'r_path'].includes(name)
		) {
			children[name] = {
				...child,
				argument: { type: 'utility:variable_name', scope, value_type: valueType, define },
			}
			continue
		}
		const childScope = ['global', 'entity', 'item', 'tree'].includes(name) ? name : scope
		const next = ['global', 'entity'].includes(childScope ?? '') ? childScope : undefined
		children[name] = withVariableNames(
			child,
			child.type === 'literal' && ['global', 'entity', 'item', 'tree'].includes(name)
				? next
				: scope,
			define || (topLevel === false && name === 'add' && child.type === 'literal'),
			child.type === 'literal' && ValueTypes.includes(name) ? name : undefined,
			false,
		)
	}
	return { ...node, children }
}

/** `variable …` and `execute if|unless variable …`, with their variable names linked. */
function variableAdditions(tree: { children?: Record<string, any> }): Record<string, unknown> {
	const additions: Record<string, unknown> = {}
	const variable = tree.children?.['variable']
	if (variable) {
		additions['variable'] = withVariableNames(variable)
	}
	const execute: Record<string, unknown> = {}
	for (const test of ['if', 'unless']) {
		const nested = tree.children?.['execute']?.children?.[test]?.children?.['variable']
		if (nested) {
			execute[test] = { children: { variable: withVariableNames(nested) } }
		}
	}
	if (Object.keys(execute).length > 0) {
		additions['execute'] = { children: execute }
	}
	return additions
}

/**
 * Utility's `summon_nbt <entity> <nbt>` (also after `execute`), with the NBT checked and
 * completed as the NBT of that entity, like vanilla's `summon`.
 */
function summonNbtAdditions(node: TreeNode | undefined): TreeNode | undefined {
	const type = node?.children?.['summon_nbt_type']
	const data = type?.children?.['summon_nbt_data']
	if (!data || data.type !== 'argument') {
		return undefined
	}
	return {
		children: {
			summon_nbt_type: {
				children: {
					summon_nbt_data: {
						argument: {
							options: { dispatcher: 'minecraft:entity', dispatchedBy: 'summon_nbt_type' },
						},
					},
				},
			},
		},
	}
}

/**
 * `tree` plus Utility's additions to vanilla commands. `body` is on vanilla's single-entity `target`
 * too, since that is the one `@s` parses as; `targets` is for the rest. Versions without `rotate`
 * only get the placeholder commands.
 */
export function withUtilityCommands<T extends { children?: Record<string, any> }>(tree: T): T {
	const additions: Record<string, unknown> = {}
	for (const name of ['%', 'placeholder']) {
		additions[name] = {
			type: 'literal',
			children: { template: PlaceholderTemplate },
			permissions: GameMasters,
		}
	}
	if (tree.children?.['rotate']) {
		additions['rotate'] = {
			children: { target: { children: { body: RotateBody } }, targets: RotateTargets },
		}
	}
	const summonRoot = summonNbtAdditions(tree.children?.['summon_nbt'])
	if (summonRoot) {
		additions['summon_nbt'] = summonRoot
	}
	const summonExecute = summonNbtAdditions(tree.children?.['execute']?.children?.['summon_nbt'])
	const variables = variableAdditions(tree)
	if (summonExecute) {
		variables['execute'] = core.merge(
			(variables['execute'] ?? {}) as object,
			{ children: { summon_nbt: summonExecute } },
		)
	}
	return core.merge(tree, { children: core.merge(additions, variables) })
}
