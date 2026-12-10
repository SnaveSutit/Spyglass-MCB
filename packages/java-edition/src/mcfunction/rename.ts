import * as core from '@spyglassmc/core'
import { localeQuote, localize } from '@spyglassmc/locales'
import { symbolLocations } from '../mcbuild/rename.js'
import { UtilityVariableNode } from './utilityVariable.js'

/** What a variable's name may be: Utility reads it as a word, and a `.` would start a tree path. */
const VariableName = /^[\w+-]+$/

/** The variable symbol node at the cursor, or the node of one of its parents. */
function variableAt(file: core.AstNode, offset: number): UtilityVariableNode | undefined {
	for (
		let node = core.AstNode.findDeepestChild({ node: file, needle: offset, endInclusive: true });
		node;
		node = node.parent
	) {
		if (UtilityVariableNode.is(node)) {
			return node
		}
	}
	return undefined
}

/** Renames Utility variables: their `variable … add`, every command that uses them and `%(…)` placeholders. */
export const variableRenameProvider: core.RenameProvider = (file, ctx) => {
	const node = variableAt(file as core.AstNode, ctx.offset)
	if (!node || !node.value) {
		return undefined
	}
	const { category } = node.options
	const symbol = ctx.symbols.lookup(category, [node.value]).symbol
	if (!symbol) {
		return undefined
	}
	return {
		range: node.range,
		placeholder: node.value,
		rename: async (newName) => {
			if (!VariableName.test(newName)) {
				return localize('mcfunction.rename.invalid-variable', localeQuote(newName))
			}
			const byUri = new Map<string, core.DocumentRenameEdits>()
			for (const location of symbolLocations(symbol)) {
				if (!location.range || ctx.isGenerated(location.uri)) {
					continue
				}
				const doc = await ctx.getDocument(location.uri)
				if (!doc) {
					continue
				}
				const entry = byUri.get(doc.uri) ?? { doc, edits: [] }
				if (!entry.edits.some((e) => e.range.start === location.range!.start)) {
					entry.edits.push({ range: location.range, text: newName })
				}
				byUri.set(doc.uri, entry)
			}
			return [...byUri.values()]
		},
	}
}
