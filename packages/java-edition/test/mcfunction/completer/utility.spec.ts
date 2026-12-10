import * as core from '@spyglassmc/core'
import { mockProjectData } from '@spyglassmc/core/test/utils.ts'
import { getMockNodes, register } from '@spyglassmc/java-edition/lib/mcfunction/completer/index.js'
import { argument } from '@spyglassmc/java-edition/lib/mcfunction/parser/index.js'
import * as mcf from '@spyglassmc/mcfunction'
import assert from 'node:assert'
import { describe, it } from 'node:test'
import { TextDocument } from 'vscode-languageserver-textdocument'

const arg = (type: string, children = {}): mcf.TreeNode => ({
	type: 'argument',
	argument: { type },
	executable: true,
	children,
} as unknown as mcf.TreeNode)

const tree = {
	type: 'root',
	children: {
		roll: { type: 'literal', children: { easing: arg('utility:template_easing') } },
		fill: { type: 'literal', children: { filter: arg('utility:template_block_filter') } },
		fall: { type: 'literal', children: { mode: arg('utility:template_fall_damage_mode') } },
		tp: { type: 'literal', children: { target: arg('utility:block_selector_single') } },
		kill: { type: 'literal', children: { target: arg('minecraft:entity') } },
		speed: { type: 'literal', children: { amount: arg('utility:template_velocity') } },
	},
} as unknown as mcf.RootTreeNode

function complete(text: string): string[] {
	const project = mockProjectData({ ctx: { loadedVersion: '1.21.5' } })
	register(project.meta)
	const doc = TextDocument.create('', 'mcfunction', 0, text)
	const node = mcf.entry(tree, argument, {})(
		new core.Source(text),
		core.ParserContext.create(project, { doc }),
	) as mcf.McfunctionNode
	core.AstNode.setParents(node)
	const ctx = core.CompleterContext.create(project, { doc, offset: text.length })
	return mcf.completer.entry(tree, getMockNodes)(node, ctx).map((item) => item.label)
}

describe('utility argument completion', () => {
	it('suggests an enum with nothing typed', () => {
		const labels = complete('roll ')
		assert.ok(labels.includes('linear') && labels.includes('ease_in_quadratic'), String(labels))
	})

	it('leaves out spellings that are only accepted', () => {
		const labels = complete('roll ')
		assert.ok(!labels.includes('easeinquad') && !labels.includes('bounce_in_out'), String(labels))
	})

	it('suggests only what the type allows', () => {
		assert.deepEqual([...complete('fall ')].sort(), ['false', 'gamerule', 'true'])
	})

	describe('@b selector', () => {
		it('is offered next to the vanilla selectors', () => {
			const labels = complete('tp ')
			assert.ok(labels.includes('@b') && labels.includes('@s'), String(labels))
		})

		it('offers its options after @b', () => {
			assert.deepEqual(complete('tp @b'), ['['])
		})

		it('offers every key, then only the unused ones', () => {
			assert.ok(complete('tp @b[').includes('block_states'))
			const labels = complete('tp @b[limit=2,')
			assert.ok(labels.includes('sort') && !labels.includes('limit'), String(labels))
		})

		it('offers a block state list', () => {
			assert.deepEqual(complete('tp @b[block_states='), ['['])
		})

		it('offers the sort modes', () => {
			assert.deepEqual([...complete('tp @b[sort=')].sort(), [
				'arbitrary',
				'furthest',
				'nearest',
				'random',
			])
		})
	})

	it('offers its entity selector options', () => {
		const labels = complete('kill @e[')
		for (const key of ['self', 'bounds', 'op', 'variable', 'float', 'int', 'bool', 'string']) {
			assert.ok(labels.includes(key), `${key} in ${labels}`)
		}
	})

	it('offers units after a number', () => {
		const labels = complete('speed 5')
		assert.deepEqual([...labels].sort(), ['bpt', 'bps', 'kmh', 'mph'].sort())
	})
})
