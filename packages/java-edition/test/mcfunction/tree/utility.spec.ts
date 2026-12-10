import * as core from '@spyglassmc/core'
import { mockProjectData } from '@spyglassmc/core/test/utils.ts'
import { argument } from '@spyglassmc/java-edition/lib/mcfunction/parser/index.js'
import { withUtilityCommands } from '@spyglassmc/java-edition/lib/mcfunction/tree/utility.js'
import * as mcf from '@spyglassmc/mcfunction'
import assert from 'node:assert'
import { describe, it } from 'node:test'
import { TextDocument } from 'vscode-languageserver-textdocument'

/** Vanilla's `rotate`: `rotate <target> (<rotation> | facing …)`. */
const vanilla = {
	type: 'root',
	children: {
		rotate: {
			type: 'literal',
			children: {
				target: {
					type: 'argument',
					argument: { type: 'minecraft:entity', single_result: true, players_only: false },
					children: {
						rotation: {
							type: 'argument',
							argument: { type: 'minecraft:rotation' },
							executable: true,
						},
						facing: { type: 'literal', children: {} },
					},
				},
			},
		},
	},
} as unknown as mcf.RootTreeNode

function errors(tree: mcf.RootTreeNode, text: string): string[] {
	const project = mockProjectData({ ctx: { loadedVersion: '1.21.5' } })
	const ctx = core.ParserContext.create(project, {
		doc: TextDocument.create('', 'mcfunction', 0, text),
	})
	mcf.entry(tree, argument, {})(new core.Source(text), ctx)
	return ctx.err.dump().map((e) => e.message)
}

describe('Utility command additions', () => {
	const tree = withUtilityCommands(vanilla)

	for (const text of ['rotate @e body 90', 'rotate @s body ~-5 true', 'rotate @a body ~']) {
		it(`accepts '${text}'`, () => {
			assert.deepEqual(errors(tree, text), [])
		})
	}

	for (const text of ['rotate @s 0 0', 'rotate @s ~ ~5']) {
		it(`still accepts vanilla '${text}'`, () => {
			assert.deepEqual(errors(tree, text), [])
		})
	}

	it('still limits vanilla rotation to one entity', () => {
		assert.notDeepEqual(errors(tree, 'rotate @e 0 0'), [])
	})

	for (const text of ['rotate @e body', 'rotate @e body 90 maybe', 'rotate @e body 90 true x']) {
		it(`rejects '${text}'`, () => {
			assert.notDeepEqual(errors(tree, text), [])
		})
	}

	it('only adds the placeholder commands to versions without rotate', () => {
		const bare = { type: 'root', children: {} } as mcf.RootTreeNode
		assert.deepEqual(Object.keys(withUtilityCommands(bare).children ?? {}).sort(), [
			'%',
			'placeholder',
		])
	})
})
