import * as core from '@spyglassmc/core/lib/index.js'
import { mockProjectData } from '@spyglassmc/core/test/utils.ts'
import { getFields } from '@spyglassmc/mcdoc/lib/runtime/completer/index.js'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TextDocument } from 'vscode-languageserver-textdocument'
import { module_ as binder, TypeDefSymbolData } from '../../lib/binder/index.js'
import { module_ as parser } from '../../lib/parser/index.js'

describe('mcdoc runtime completer getFields()', () => {
	it('gives each field the kind of value it takes', async () => {
		const project = mockProjectData()
		const doc = TextDocument.create('test.mcdoc', '', 0, '')
		const source = 'type Ids = [string]\n'
			+ 'enum(int) Color { Red = 0 }\n'
			+ 'dispatch minecraft:sub[vehicle] to struct { a?: int }\n'
			+ 'dispatch minecraft:sub[%unknown] to string\n'
			+ 'dispatch minecraft:sub[fixed] to int[]\n'
			+ 'type Test = struct {\n'
			+ '\ts: string,\n'
			+ '\tb: byte,\n'
			+ '\tf: float,\n'
			+ '\tbools: boolean,\n'
			+ '\tlongs: long[],\n'
			+ '\tpair: [int, int],\n'
			+ '\tids: Ids,\n'
			+ '\tlit: "x",\n'
			+ '\tcolor: Color,\n'
			+ '\tvehicle: minecraft:sub[[%key]],\n'
			+ '\tother: minecraft:sub[[%key]],\n'
			+ '\tstatic: minecraft:sub[fixed],\n'
			+ '\tby_type: minecraft:sub[[type]],\n'
			+ '\tmixed: (int | string),\n'
			+ '\tsame: (string | "y"),\n'
			+ '}\n'
		const parsed = parser(new core.Source(source), core.ParserContext.create(project, { doc }))
		assert.notEqual(parsed, core.Failure)
		project.symbols.query(doc, 'mcdoc', '::test').enter({
			data: { data: { nextAnonymousIndex: 0 } },
			usage: { type: 'definition' },
		})
		await binder(parsed as never, {
			...core.BinderContext.create(project, { doc }),
			moduleIdentifier: '::test',
		})
		const typeDef = project.symbols.query(doc, 'mcdoc', '::test::Test')
			.getData(TypeDefSymbolData.is)?.typeDef
		assert.ok(typeDef)

		const fields = getFields(
			typeDef as never,
			core.CompleterContext.create(project, { doc, offset: 0 }),
		)
		assert.deepEqual(Object.fromEntries(fields.map((f) => [f.key, f.valueKind])), {
			s: 'string',
			b: 'byte',
			f: 'float',
			bools: 'boolean',
			longs: 'long_array',
			pair: 'list',
			ids: 'list',
			lit: 'string',
			color: 'int',
			vehicle: 'struct',
			other: 'string',
			static: 'int_array',
			by_type: undefined,
			mixed: undefined,
			same: 'string',
		})
	})
})
