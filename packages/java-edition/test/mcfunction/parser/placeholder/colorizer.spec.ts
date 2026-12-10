import * as core from '@spyglassmc/core'
import { mockProjectData } from '@spyglassmc/core/test/utils.ts'
import {
	carveTokens,
	placeholderTemplate,
} from '@spyglassmc/java-edition/lib/mcfunction/colorizer/placeholder.js'
import { argument } from '@spyglassmc/java-edition/lib/mcfunction/parser/index.js'
import { setPlaceholderTree } from '@spyglassmc/java-edition/lib/mcfunction/parser/placeholder.js'
import { withUtilityCommands } from '@spyglassmc/java-edition/lib/mcfunction/tree/utility.js'
import * as mcf from '@spyglassmc/mcfunction'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TextDocument } from 'vscode-languageserver-textdocument'
import { tree as stubTree } from '../../../mcbuild/parser/utils.ts'

const tree = withUtilityCommands(stubTree)

/** `[text, type]` for each token of the template in `text`, in order. */
function rawTokens(text: string) {
	setPlaceholderTree(tree)
	const project = mockProjectData({ ctx: { loadedVersion: '1.21.5' } })
	const doc = TextDocument.create('', 'mcfunction', 0, text)
	const parseCtx = core.ParserContext.create(project, { doc })
	const file = mcf.entry(tree, argument, {})(new core.Source(text), parseCtx) as core.AstNode
	const find = (n: core.AstNode): core.AstNode | undefined =>
		n.type === 'mcfunction:utility_placeholder_template'
			? n
			: n.children?.map(find).find((x) => x)
	const template = find(file)!
	const ctx = core.ColorizerContext.create(project, { doc })
	return placeholderTemplate(template as never, ctx)
}

function tokens(text: string): [string, string][] {
	return rawTokens(text).map((t) => [text.slice(t.range.start, t.range.end), t.type])
}

describe('placeholder colors', () => {
	it('colors the delimiters, the key and the math of each placeholder', () => {
		const result = tokens('% say %(entity_x) %{(entity_y)+sqrt(4) r=0.5}')
		const placeholders = result.filter(([, type]) => type !== 'string')
		assert.deepEqual(placeholders, [
			['%(', 'operator'],
			['entity_x', 'property'],
			[')', 'operator'],
			['%{', 'operator'],
			['entity_y', 'property'],
			['+', 'operator'],
			['sqrt', 'function'],
			['4', 'number'],
			['r', 'keyword'],
			['=', 'operator'],
			['0.5', 'number'],
			['}', 'operator'],
		])
	})

	it('colors repeat{count}:"text" piece by piece', () => {
		const result = tokens('% say %(repeat{3}:"=")').filter(([, type]) =>
			type !== 'string' || true
		)
		assert.deepEqual(result.slice(0, 8), [
			['%(', 'operator'],
			['repeat', 'keyword'],
			['{', 'operator'],
			['3', 'number'],
			['}', 'operator'],
			[':', 'operator'],
			['"="', 'string'],
			[')', 'operator'],
		])
	})

	it('gives tokens in order, without overlaps, around plain text', () => {
		const result = rawTokens('% say a %(entity_x) b %@p(player_name) c')
		assert.ok(result.length > 0)
		for (let i = 1; i < result.length; i++) {
			assert.ok(result[i].range.start >= result[i - 1].range.end, JSON.stringify(result))
		}
	})

	it('cuts a token around the placeholder inside it', () => {
		const token = core.ColorToken.create(core.Range.create(0, 20), 'string')
		const result = carveTokens([token], [core.Range.create(5, 10), core.Range.create(12, 14)])
		assert.deepEqual(result.map((t) => [t.range.start, t.range.end]), [[0, 5], [10, 12], [
			14,
			20,
		]])
	})

	it('drops a token that is inside a hole', () => {
		const token = core.ColorToken.create(core.Range.create(5, 8), 'number')
		assert.deepEqual(carveTokens([token], [core.Range.create(4, 10)]), [])
	})
})
