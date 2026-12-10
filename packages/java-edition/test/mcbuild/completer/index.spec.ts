import {
	BinderContext,
	CompleterContext,
	Failure,
	Logger,
	MetaRegistry,
	ParserContext,
	Source,
} from '@spyglassmc/core'
import * as core from '@spyglassmc/core'
import { mockProjectData } from '@spyglassmc/core/test/utils.ts'
import { register as registerBinder } from '@spyglassmc/java-edition/lib/mcbuild/binder/index.js'
import { entry as completerEntry } from '@spyglassmc/java-edition/lib/mcbuild/completer/index.js'
import { entry as parse } from '@spyglassmc/java-edition/lib/mcbuild/parser/index.js'
import { getMockNodes } from '@spyglassmc/java-edition/lib/mcfunction/completer/index.js'
import * as mcf from '@spyglassmc/mcfunction'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TextDocument } from 'vscode-languageserver-textdocument'
import { realArgument, tree } from '../parser/utils.ts'

const parser = parse({ tree, argument: realArgument, commandOptions: {} })
const complete = completerEntry({
	command: mcf.completer.command(tree, getMockNodes),
	parse: mcf.command(tree, realArgument, {}),
})

/** Completes at the `|` in `content`; `extraFiles` are bound first. */
function completeAt(
	content: string,
	uri = 'file:///pack/src/main.mcb',
	extraFiles: Record<string, string> = {},
	completer = complete,
): string[] {
	const offset = content.indexOf('|')
	assert.notEqual(offset, -1, 'content must contain a `|` cursor marker')
	const text = content.slice(0, offset) + content.slice(offset + 1)

	const meta = new MetaRegistry()
	registerBinder(meta)
	meta.registerCompleter('mcfunction:command_child/literal', core.completer.literal)
	const project = mockProjectData({ meta, logger: Logger.create() })

	const bindOne = (u: string, c: string) => {
		const doc = TextDocument.create(u, 'mc-build', 0, c)
		const node = parser(new Source(c), ParserContext.create(project, { doc }))
		if (node === Failure) {
			throw new Error(`parse failed for ${u}`)
		}
		core.AstNode.setParents(node)
		void meta.getBinder(node.type)(node, BinderContext.create(project, { doc }))
		return node
	}
	for (const [u, c] of Object.entries(extraFiles)) {
		bindOne(u, c)
	}
	const doc = TextDocument.create(uri, 'mc-build', 0, text)
	const node = bindOne(uri, text)

	const ctx = CompleterContext.create(project, { doc, offset })
	return completer(node, ctx).map((i) => i.label)
}

describe('mc-build completer', () => {
	it('parses a command whose `{` spans `\\` continuation lines as one line', () => {
		const parsed: string[] = []
		const spy = completerEntry({
			command: mcf.completer.command(tree, getMockNodes),
			parse: (src, ctx) => {
				parsed.push(src.string)
				return mcf.command(tree, realArgument, {})(src, ctx)
			},
		})
		const content = "function f {\n\tsay hi { \\\n\t\tTags:['a'], \\\n\t\t|\n\t}\n}"
		completeAt(content, undefined, {}, spy)
		assert.deepEqual(parsed, ["say hi { Tags:['a'],  }"])
	})

	it('offers statement keywords at the start of a fresh line in a function body', () => {
		const labels = completeAt('function t {\n\t|\n}')
		for (
			const kw of [
				'function',
				'schedule',
				'execute',
				'block',
				'return run',
				'eq',
				'IF',
				'REPEAT',
			]
		) {
			assert.ok(labels.includes(kw), `expected "${kw}", got ${JSON.stringify(labels)}`)
		}
	})

	it('offers a partially-typed statement keyword', () => {
		const labels = completeAt('function t {\n\tsch|\n}')
		assert.ok(labels.includes('schedule'))
	})

	it('offers vanilla command names at the start of a statement', () => {
		const labels = completeAt('function t {\n\t|\n}')
		assert.ok(labels.includes('say'), JSON.stringify(labels))
		assert.ok(labels.includes('scoreboard'))
	})

	it('offers command names for a partially-typed first word', () => {
		const labels = completeAt('function t {\n\tscor|\n}')
		assert.ok(labels.includes('scoreboard'), JSON.stringify(labels))
	})

	it('completes command arguments after the first word', () => {
		assert.deepEqual(
			completeAt('function t {\n\texecute |\n}').sort(),
			['as', 'at', 'if', 'run', 'unless'],
		)
		assert.deepEqual(completeAt('function t {\n\tscoreboard |\n}').sort(), [
			'objectives',
			'players',
		])
	})

	it('completes commands inside execute / block bodies', () => {
		const labels = completeAt('function t {\n\texecute as @s run {\n\t\t|\n\t}\n}')
		assert.ok(labels.includes('say'), JSON.stringify(labels))
		assert.ok(labels.includes('execute'))
	})

	it('offers in-scope template names in a function body', () => {
		const labels = completeAt(
			'import ./t.mcbt\nfunction t {\n\t|\n}',
			'file:///pack/src/main.mcb',
			{ 'file:///pack/src/t.mcbt': 'template greet {\n\twith {\n\t\tsay hi\n\t}\n}\n' },
		)
		assert.ok(labels.includes('greet'), `got ${JSON.stringify(labels)}`)
	})

	it('offers top-level keywords at the start of a .mcb file', () => {
		const labels = completeAt('|', 'file:///pack/src/main.mcb')
		for (const kw of ['function', 'dir', 'clock', 'import', 'tag', 'loot_table', 'worldgen']) {
			assert.ok(labels.includes(kw), `expected "${kw}", got ${JSON.stringify(labels)}`)
		}
		assert.ok(!labels.includes('template'))
	})

	it('offers .mcbt top-level keywords', () => {
		const labels = completeAt('|', 'file:///pack/src/t.mcbt')
		assert.deepEqual(labels.sort(), ['import', 'template'])
	})

	it('offers with / load / tick inside a template', () => {
		const labels = completeAt('template t {\n\t|\n}', 'file:///pack/src/t.mcbt')
		assert.deepEqual(labels.sort(), ['load', 'tick', 'tld with', 'with'])
	})

	it('offers templates by where they can be called', () => {
		const lib = {
			'file:///pack/src/t.mcbt': 'template gen {\n\ttld with name:word {\n\t}\n}\n'
				+ 'template say_it {\n\twith {\n\t\tsay hi\n\t}\n}\n',
		}
		const top = completeAt('import ./t.mcbt\n|', 'file:///pack/src/main.mcb', lib)
		assert.ok(top.includes('gen') && !top.includes('say_it'), JSON.stringify(top))
		const inDir = completeAt(
			'import ./t.mcbt\ndir d {\n\tREPEAT(x) as i {\n\t\t|\n\t}\n}',
			'file:///pack/src/main.mcb',
			lib,
		)
		assert.ok(inDir.includes('gen') && inDir.includes('function'), JSON.stringify(inDir))
		const inFunction = completeAt(
			'import ./t.mcbt\nfunction f {\n\t|\n}',
			'file:///pack/src/main.mcb',
			lib,
		)
		assert.ok(
			inFunction.includes('say_it') && !inFunction.includes('gen'),
			JSON.stringify(inFunction),
		)
	})

	it('offers top-level keywords inside a `tld with` body', () => {
		const labels = completeAt(
			'template t {\n\ttld with {\n\t\t|\n\t}\n}',
			'file:///pack/src/t.mcbt',
		)
		assert.ok(labels.includes('function') && labels.includes('json'), JSON.stringify(labels))
	})

	it('offers reference prefixes and function ids after `function `', () => {
		const labels = completeAt('function t {\n\tfunction |\n}')
		assert.ok(labels.includes('./'))
		assert.ok(labels.includes('#'))
		assert.ok(labels.includes('^0'))
	})

	const REFS = 'function alpha {\n\tsay a\n}\n'
		+ 'dir folder {\n\tfunction beta {\n\t\tsay b\n\t}\n\tfunction caller {\n\t\tXX\n\t}\n}\n'

	it('offers `./`-relative spellings anchored at the current dir', () => {
		const labels = completeAt(REFS.replace('XX', 'function ./|'))
		assert.deepEqual(labels.sort(), ['./beta', './caller'])
	})

	it('offers `../` spellings that actually climb out of the current dir', () => {
		const labels = completeAt(REFS.replace('XX', 'function ../|'))
		assert.deepEqual(labels, ['../alpha'])
	})

	it('offers `*` project-absolute spellings for same-namespace functions', () => {
		const labels = completeAt(REFS.replace('XX', 'function *|'))
		assert.deepEqual(labels.sort(), ['*alpha', '*folder/beta', '*folder/caller'])
	})

	it('filters fully-qualified ids by the typed namespace prefix', () => {
		const labels = completeAt(REFS.replace('XX', 'function main:|'))
		assert.ok(labels.every((l) => l.startsWith('main:')))
		assert.ok(labels.includes('main:alpha'))
	})

	it('completes relative spellings for `schedule function` targets', () => {
		const labels = completeAt(REFS.replace('XX', 'schedule function ./|'))
		assert.deepEqual(labels.sort(), ['./beta', './caller'])
	})

	it('offers schedule sub-keywords after `schedule `', () => {
		const labels = completeAt('function t {\n\tschedule |\n}')
		assert.ok(labels.includes('function'))
		assert.ok(labels.includes('clear'))
		assert.ok(labels.includes('1t'))
	})

	it('offers tag registries after `tag `', () => {
		const labels = completeAt('tag |', 'file:///pack/src/main.mcb')
		assert.ok(labels.includes('function'))
		assert.ok(labels.includes('block'))
	})

	it('leaves import paths to the async provider', () => {
		assert.deepEqual(completeAt('import |'), [])
		assert.deepEqual(completeAt('import ./li|'), [])
	})

	it('does not offer keywords once a command line has arguments', () => {
		const labels = completeAt('function t {\n\tsay hello |\n}')
		assert.ok(!labels.includes('schedule'))
		assert.ok(!labels.includes('execute'))
	})
})
