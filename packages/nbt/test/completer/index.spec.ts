import * as core from '@spyglassmc/core'
import { mockProjectData } from '@spyglassmc/core/test/utils.ts'
import type * as mcdoc from '@spyglassmc/mcdoc'
import { register } from '@spyglassmc/nbt/lib/completer/index.js'
import type { NbtCompoundNode } from '@spyglassmc/nbt/lib/node/index.js'
import { compound } from '@spyglassmc/nbt/lib/parser/index.js'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TextDocument } from 'vscode-languageserver-textdocument'

describe('nbt compound completer', () => {
	it('inserts a value placeholder by type after a key', () => {
		const project = mockProjectData()
		register(project.meta)
		const doc = TextDocument.create('file:///test.snbt', 'snbt', 0, '{}')
		const node = compound(
			new core.Source('{}'),
			core.ParserContext.create(project, { doc }),
		) as NbtCompoundNode
		const field = (key: string, type: mcdoc.McdocType): mcdoc.StructTypePairField => ({
			kind: 'pair',
			key: { kind: 'literal', value: { kind: 'string', value: key } } as never,
			type,
		})
		node.typeDef = {
			kind: 'struct',
			fields: [
				field('count', { kind: 'byte' }),
				field('name', { kind: 'string' }),
				field('ids', { kind: 'int_array' }),
				field('tag', { kind: 'struct', fields: [] }),
				field('either', {
					kind: 'union',
					members: [{ kind: 'int' }, { kind: 'string' }],
				}),
			],
		} as never
		const items = project.meta.getCompleter('nbt:compound')(
			node,
			core.CompleterContext.create(project, { doc, offset: 1 }),
		)
		assert.deepEqual(
			Object.fromEntries(items.map((i) => [i.label, [i.insertText, !!i.retrigger]])),
			{
				count: ['count:${1:0}b', false],
				name: ['name:"$1"', true],
				ids: ['ids:[I;$1]', false],
				tag: ['tag:{$1}', false],
				either: ['either:$1', true],
			},
		)
	})
})
