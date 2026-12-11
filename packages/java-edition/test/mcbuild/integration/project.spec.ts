import type {
	CompletionItem,
	Externals,
	FileWatcher,
	FileWatcherEventMap,
	PosRangeLanguageError,
	ProjectInitializer,
	RootUriString,
} from '@spyglassmc/core'
import {
	completer as coreCompleter,
	CompleterContext,
	ConfigService,
	EventDispatcher,
	fileUtil,
	Logger,
	merge,
	Service,
	UriStore,
	VanillaConfig,
} from '@spyglassmc/core'
import { getNodeJsExternals } from '@spyglassmc/core/lib/nodejs.js'
import {
	registerCustomResources,
	registerUriBuilders,
	uriBinder,
} from '@spyglassmc/java-edition/lib/binder/index.js'
import { ReleaseVersion } from '@spyglassmc/java-edition/lib/dependency/index.js'
import { register as registerBinder } from '@spyglassmc/java-edition/lib/mcbuild/binder/index.js'
import { register as registerChecker } from '@spyglassmc/java-edition/lib/mcbuild/checker/index.js'
import { entry as mcbCompleterEntry } from '@spyglassmc/java-edition/lib/mcbuild/completer/index.js'
import { importCompletion } from '@spyglassmc/java-edition/lib/mcbuild/importCompletion.js'
import { importDefinition } from '@spyglassmc/java-edition/lib/mcbuild/imports.js'
import { entry } from '@spyglassmc/java-edition/lib/mcbuild/parser/index.js'
import { addFunction } from '@spyglassmc/java-edition/lib/mcbuild/quickFix.js'
import { renameProvider } from '@spyglassmc/java-edition/lib/mcbuild/rename.js'
import {
	templateSignatureHelp,
	vanillaSignatureHelp,
} from '@spyglassmc/java-edition/lib/mcbuild/signatureHelp.js'
import {
	getMockNodes,
	register as registerArgumentCompleters,
} from '@spyglassmc/java-edition/lib/mcfunction/completer/index.js'
import { placeholderTemplateCompleter } from '@spyglassmc/java-edition/lib/mcfunction/completer/placeholder.js'
import { argument } from '@spyglassmc/java-edition/lib/mcfunction/parser/index.js'
import { setPlaceholderTree } from '@spyglassmc/java-edition/lib/mcfunction/parser/placeholder.js'
import { variableRenameProvider } from '@spyglassmc/java-edition/lib/mcfunction/rename.js'
import { applyMigrations } from '@spyglassmc/java-edition/lib/mcfunction/tree/migrations.js'
import { withUtilityCommands } from '@spyglassmc/java-edition/lib/mcfunction/tree/utility.js'
import { register as registerUtilityVariable } from '@spyglassmc/java-edition/lib/mcfunction/utilityVariable.js'
import * as json from '@spyglassmc/json'
import * as mcdoc from '@spyglassmc/mcdoc'
import * as mcf from '@spyglassmc/mcfunction'
import * as nbt from '@spyglassmc/nbt'
import { memfs } from 'memfs'
import assert from 'node:assert/strict'
import type fsp from 'node:fs/promises'
import { describe, it } from 'node:test'
import { tree as stubTree } from '../parser/utils.ts'

const word = { type: 'argument', argument: { type: 'minecraft:word' } }
const variableBranch = (valueType: string, argument: string) => ({
	type: 'literal',
	children: {
		add: {
			type: 'literal',
			children: {
				[valueType]: {
					type: 'literal',
					children: {
						name: {
							...word,
							children: {
								value: { type: 'argument', argument: { type: argument }, executable: true },
							},
						},
					},
				},
			},
		},
		get: {
			type: 'literal',
			children: {
				[valueType]: { type: 'literal', children: { name: { ...word, executable: true } } },
			},
		},
	},
})

/** The stub tree with Utility's `%`, and a small `variable` command in the shape its tree has. */
const tree = withUtilityCommands(merge(stubTree, {
	children: {
		variable: {
			type: 'literal',
			children: {
				global: merge(variableBranch('int', 'minecraft:integer'), {
					children: {
						add: {
							children: {
								string: {
									type: 'literal',
									children: {
										name: {
											...word,
											children: {
												value: {
													type: 'argument',
													argument: { type: 'minecraft:greedy_string' },
													executable: true,
												},
											},
										},
									},
								},
							},
						},
					},
				}),
				entity: variableBranch('int', 'minecraft:integer'),
			},
		},
	},
}))
setPlaceholderTree(tree)
let activeTree = tree

const CacheRoot: RootUriString = 'file:///cache/'
const ProjectRoot: RootUriString = 'file:///root/'

/** A file watcher that only reports the initial scan. */
class TestFileWatcher extends EventDispatcher<FileWatcherEventMap> implements FileWatcher {
	readonly #watchedFiles = new UriStore()
	readonly #externals: Externals
	readonly #locations: readonly RootUriString[]
	constructor(externals: Externals, locations: readonly RootUriString[]) {
		super()
		this.#externals = externals
		this.#locations = locations
	}
	get watchedFiles(): UriStore {
		return this.#watchedFiles
	}
	async ready(): Promise<void> {
		for (const location of this.#locations) {
			for (const uri of await fileUtil.getAllFiles(this.#externals, location)) {
				this.#watchedFiles.add(uri)
			}
		}
		this.emit('ready', undefined)
	}
	async close(): Promise<void> {}
}

/** Just the mc-build pieces, skipping the network-bound java-edition initializer. */
const mcbuildInitializer: ProjectInitializer = ({ meta }) => {
	const tree = activeTree
	const parser = entry({ tree, argument, commandOptions: {} })
	const completer = mcbCompleterEntry({
		command: mcf.completer.command(tree, getMockNodes),
		parse: mcf.command(tree, argument, {}),
	})
	meta.registerLanguage('mc-build', {
		extensions: ['.mcb'],
		parser,
		completer,
		recheckOnCrossFileChange: true,
	})
	meta.registerLanguage('mc-build-template', {
		extensions: ['.mcbt'],
		parser,
		completer,
		recheckOnCrossFileChange: true,
	})
	meta.registerLanguage('mcfunction', {
		extensions: ['.mcfunction'],
		parser: mcf.entry(tree, argument),
	})
	registerArgumentCompleters(meta)
	registerUtilityVariable(meta)
	meta.registerRenameProvider(variableRenameProvider)
	meta.registerCompleter(
		'mcfunction:utility_placeholder_template',
		placeholderTemplateCompleter(tree, getMockNodes, argument),
	)
	meta.registerUriBinder(uriBinder)
	registerUriBuilders(meta)
	meta.registerCompleter('mcfunction:command_child/literal', coreCompleter.literal)
	meta.registerGeneratedFolder('mcb.config.js', 'data')
	meta.registerUndeclaredSymbolAction('function', addFunction)
	meta.registerSignatureHelpProvider(templateSignatureHelp)
	meta.registerRenameProvider(renameProvider)
	meta.registerCompletionProvider(importCompletion)
	meta.registerDefinitionProvider(importDefinition)
	// Like java-edition's, against the version this harness loads.
	const { validator } = mcdoc.runtime.attribute
	mcdoc.runtime.registerAttribute(meta, 'since', validator.string, {
		filterElement: (config) => ReleaseVersion.cmp('1.21', config as ReleaseVersion) >= 0,
	})
	mcdoc.runtime.registerAttribute(meta, 'until', validator.string, {
		filterElement: (config) => ReleaseVersion.cmp('1.21', config as ReleaseVersion) < 0,
	})
	registerBinder(meta)
	registerChecker(meta)
	meta.registerSignatureHelpProvider(vanillaSignatureHelp(tree as never))
	return { loadedVersion: '1.21' }
}

interface Harness {
	project: Service['project']
	service: Service
	errors: Map<string, readonly PosRangeLanguageError[]>
}

async function setup(files: Record<string, string>, useTree = tree): Promise<Harness> {
	activeTree = useTree
	setPlaceholderTree(useTree)
	const { fs } = memfs(files, '/')
	const externals = getNodeJsExternals({
		cacheRoot: CacheRoot,
		logger: Logger.noop(),
		nodeFsp: fs.promises as unknown as typeof fsp,
	})
	const service = new Service({
		logger: Logger.noop(),
		project: {
			cacheRoot: CacheRoot,
			defaultConfig: ConfigService.merge(VanillaConfig, { env: { dependencies: [] } }),
			externals,
			initializers: [
				mcdoc.initialize,
				json.getInitializer(),
				nbt.initialize,
				mcbuildInitializer,
			],
			projectRoots: [ProjectRoot],
		},
	})
	const { project } = service
	const errors = new Map<string, readonly PosRangeLanguageError[]>()
	project.on('documentErrored', ({ uri, errors: e }) => errors.set(uri, e))
	project.on('documentUpdated', ({ doc }) => {
		if (!errors.has(doc.uri)) {
			errors.set(doc.uri, [])
		}
	})
	await project.init()
	await project.ready({ projectRootsWatcher: new TestFileWatcher(externals, [ProjectRoot]) })
	return { project, service, errors }
}

function messagesFor(errors: Harness['errors'], uri: string): string[] {
	return (errors.get(uri) ?? []).map((e) => e.message)
}

describe('mcbuild integration (real Project pipeline)', () => {
	it('resolves a template call across an import, both file orderings', async () => {
		const main = 'import ./templates.mcbt\nfunction demo {\n\tgreet\n\tgreet_name hello\n}\n'
		const templates = 'template greet {\n\twith {\n\t\tsay hi\n\t}\n}\n'
			+ 'template greet_name {\n\twith name:raw {\n\t\tsay hi <%name%>\n\t}\n}\n'
		const { project, errors } = await setup({
			'/root/pack.mcmeta': JSON.stringify({ pack: { pack_format: 48, description: '' } }),
			'/root/src/main.mcb': main,
			'/root/src/templates.mcbt': templates,
		})
		try {
			await project.analyzeProject()
			assert.deepEqual(messagesFor(errors, `${ProjectRoot}src/main.mcb`), [])
			assert.deepEqual(messagesFor(errors, `${ProjectRoot}src/templates.mcbt`), [])
		} finally {
			await project.close()
		}
	})

	it('re-checks an open caller after a template is added to an open imported file', async () => {
		const mainUri = `${ProjectRoot}src/main.mcb`
		const templatesUri = `${ProjectRoot}src/templates.mcbt`
		const main = 'import ./templates.mcbt\nfunction demo {\n\twrap {\n\t\tsay body\n\t}\n}\n'
		const { project, errors } = await setup({
			'/root/pack.mcmeta': JSON.stringify({ pack: { pack_format: 48, description: '' } }),
			'/root/src/main.mcb': main,
			'/root/src/templates.mcbt': '# empty\n',
		})
		try {
			await project.analyzeProject()
			await project.onDidOpen(mainUri, 'mc-build', 1, main)
			await project.onDidOpen(templatesUri, 'mc-build-template', 1, '# empty\n')
			await project.ensureClientManagedChecked(mainUri)
			assert.notDeepEqual(messagesFor(errors, mainUri), [], 'not a template yet')

			await project.onDidChange(
				templatesUri,
				[{ text: 'template wrap {\n\twith content:block {\n\t\tsay wrapped\n\t}\n}\n' }],
				2,
			)
			assert.deepEqual(messagesFor(errors, mainUri), [])
		} finally {
			await project.close()
		}
	})

	it('flags a template call with the wrong argument count through the pipeline', async () => {
		const mainUri = `${ProjectRoot}src/main.mcb`
		const { project, errors } = await setup({
			'/root/pack.mcmeta': JSON.stringify({ pack: { pack_format: 48, description: '' } }),
			'/root/src/main.mcb': 'import ./t.mcbt\nfunction demo {\n\tadd 1 2 3\n}\n',
			'/root/src/t.mcbt': 'template add {\n\twith a:int b:int {\n\t\tsay <%a%>\n\t}\n}\n',
		})
		try {
			await project.analyzeProject()
			const msgs = messagesFor(errors, mainUri)
			assert.ok(
				msgs.some((m) => /add/.test(m)),
				`expected an "add" arg-count diagnostic, got ${JSON.stringify(msgs)}`,
			)
		} finally {
			await project.close()
		}
	})

	it('matches top-level calls against `tld with` overloads only', async () => {
		const mainUri = `${ProjectRoot}src/main.mcb`
		const { project, errors } = await setup({
			'/root/src/main.mcb': 'import ./t.mcbt\n'
				+ 'counter kills\n'
				+ 'make_function greet {\n\tsay hello\n}\n'
				+ 'REPEAT([1]) as i {\n\tcounter loop_<%i%>\n}\n'
				+ 'say_it\n'
				+ 'nonsense here\n'
				+ 'function f {\n\tcounter kills\n\tsay_it\n\tgen\n}\n',
			'/root/src/t.mcbt': 'template counter {\n'
				+ '\ttld with name:word {\n\t\tfunction <%name%>_inc {\n\t\t\tsay hi\n\t\t}\n'
				+ '\t\tdamage_type <%name%> { scaling: never }\n\t}\n'
				+ '\twith name:word {\n\t\tfunction ./<%name%>_inc\n\t}\n}\n'
				+ 'template make_function {\n\ttld with name:word body:block {\n\t\tfunction <%name%> {\n\t\t\t<%embed(body)%>\n\t\t}\n\t}\n}\n'
				+ 'template say_it {\n\twith {\n\t\tsay hi\n\t}\n}\n'
				+ 'template gen {\n\ttld with {\n\t}\n}\n',
		})
		try {
			await project.analyzeProject()
			assert.deepEqual(messagesFor(errors, `${ProjectRoot}src/t.mcbt`), [])
			assert.deepEqual(messagesFor(errors, mainUri), [
				"Template “say_it” has no “tld with” overload, so it can't be called at the top level",
				'Unexpected token nonsense here',
				'Template “gen” only has “tld with” overloads, so it can only be called at the top level of a .mcb file',
			])
		} finally {
			await project.close()
		}
	})

	it('offers only `tld with` signatures and hover at the top level', async () => {
		const { project, service, doc, node, offset } = await openAt(
			'import ./t.mcbt\ncounter |\n',
			{
				'/root/src/t.mcbt': 'template counter {\n\ttld with name:word {\n\t}\n'
					+ '\twith a:int b:int {\n\t}\n}\n',
			},
		)
		try {
			const help = service.getSignatureHelp(node, doc, offset)
			assert.deepEqual(help?.signatures.map((s) => s.label), ['counter name:word'])
			const hover = service.getHover(node, doc, offset - 3)?.markdown ?? ''
			assert.match(hover, /counter name:word {2}# top level\ncounter a:int b:int/)
		} finally {
			await project.close()
		}
	})

	it('type-checks template arguments through the pipeline', async () => {
		const mainUri = `${ProjectRoot}src/main.mcb`
		const { project, errors } = await setup({
			'/root/pack.mcmeta': JSON.stringify({ pack: { pack_format: 48, description: '' } }),
			'/root/src/t.mcbt': 'template pos {\n\twith x:int y:int z:int {\n\t\tsay <%x%>\n\t}\n}\n'
				+ 'template wrap {\n\twith content:block {\n\t\tsay w\n\t}\n}\n',
			'/root/src/main.mcb': 'import ./t.mcbt\n'
				+ 'function ok {\n\tpos 1 2 3\n\tpos <%1%> -5 <%3%>\n\twrap {\n\t\tsay body\n\t}\n}\n'
				+ 'function bad {\n\tpos 1 two 3\n\twrap nope\n}\n',
		})
		try {
			await project.analyzeProject()
			const msgs = messagesFor(errors, mainUri)
			assert.equal(
				msgs.filter((m) => /No overload/.test(m)).length,
				2,
				JSON.stringify(msgs),
			)
		} finally {
			await project.close()
		}
	})

	it('parses and checks a standalone .mcb file with no imports', async () => {
		const uri = `${ProjectRoot}src/solo.mcb`
		const { project, errors } = await setup({
			'/root/pack.mcmeta': JSON.stringify({ pack: { pack_format: 48, description: '' } }),
			'/root/src/solo.mcb': 'function t {\n\tsay hello\n\teq a b = c d + 1\n}\n',
		})
		try {
			await project.analyzeProject()
			assert.deepEqual(messagesFor(errors, uri), [])
		} finally {
			await project.close()
		}
	})

	it('links function calls to their definition across files (go-to-definition / find-references)', async () => {
		const aUri = `${ProjectRoot}src/a.mcb`
		const bUri = `${ProjectRoot}src/b.mcb`
		const { project } = await setup({
			'/root/pack.mcmeta': JSON.stringify({ pack: { pack_format: 48, description: '' } }),
			'/root/src/a.mcb': 'function foo {\n\tsay hi\n}\n',
			'/root/src/b.mcb': 'function bar {\n\tfunction a:foo\n\tfunction ./local\n}\n'
				+ 'function local {\n\tsay x\n}\n',
		})
		try {
			await project.analyzeProject()
			const fns = project.symbols.global['function'] ?? {}

			const foo = fns['a:foo']
			assert.ok(foo, 'a:foo symbol should exist')
			assert.equal(foo.definition?.length, 1)
			assert.equal(foo.definition?.[0].uri, aUri)
			assert.equal(foo.reference?.length, 1)
			assert.equal(foo.reference?.[0].uri, bUri)

			const local = fns['b:local']
			assert.equal(local?.definition?.[0].uri, bUri)
			assert.equal(local?.reference?.[0].uri, bUri)
		} finally {
			await project.close()
		}
	})

	it('completes statement keywords + imported templates via the real completer pipeline', async () => {
		const mainUri = `${ProjectRoot}src/main.mcb`
		const before = 'import ./t.mcbt\nfunction demo {\n\t'
		const main = before + '\n}\n'
		const { project } = await setup({
			'/root/pack.mcmeta': JSON.stringify({ pack: { pack_format: 48, description: '' } }),
			'/root/src/t.mcbt': 'template greet {\n\twith {\n\t\tsay hi\n\t}\n}\n',
			'/root/src/main.mcb': main,
		})
		try {
			await project.analyzeProject()
			await project.onDidOpen(mainUri, 'mc-build', 1, main)
			const docAndNode = await project.ensureClientManagedChecked(mainUri)
			assert.ok(docAndNode)
			const items = coreCompleter.file(
				docAndNode.node,
				CompleterContext.create(project as never, {
					doc: docAndNode.doc,
					offset: before.length,
				}),
			)
			const labels = items.map((i) => i.label)
			assert.ok(labels.includes('schedule'), JSON.stringify(labels))
			assert.ok(labels.includes('execute'))
			assert.ok(labels.includes('greet'), 'imported template should be offered')
		} finally {
			await project.close()
		}
	})

	/** Completes at the `|` in file `open`. */
	async function completeInProject(
		files: Record<string, string>,
		open: string,
	): Promise<string[]> {
		return (await completeItemsInProject(files, open)).map((i) => i.label)
	}

	/** Like `completeInProject`, but returns the whole items. */
	async function completeItemsInProject(
		files: Record<string, string>,
		open: string,
		triggerCharacter?: string,
		useTree = tree,
	): Promise<CompletionItem[]> {
		const marked = files[open]
		const offset = marked.indexOf('|')
		assert.notEqual(offset, -1, 'a file must contain the `|` cursor marker')
		const clean = { ...files, [open]: marked.replace('|', '') }
		const openUri = `${ProjectRoot}${open.replace(/^\/root\//, '')}`
		const fsFiles = Object.fromEntries(
			Object.entries(clean).map(([k, v]) => [k.startsWith('/') ? k : `/root/${k}`, v]),
		)
		fsFiles['/root/pack.mcmeta'] = JSON.stringify({
			pack: { pack_format: 48, description: '' },
		})
		const { project } = await setup(fsFiles, useTree)
		try {
			await project.analyzeProject()
			const text = clean[open]
			await project.onDidOpen(openUri, 'mc-build', 1, text)
			const docAndNode = await project.ensureClientManagedChecked(openUri)
			assert.ok(docAndNode)
			const items = coreCompleter.file(
				docAndNode.node,
				CompleterContext.create(project as never, {
					doc: docAndNode.doc,
					offset,
					triggerCharacter,
				}),
			)
			return items
		} finally {
			await project.close()
		}
	}

	it('completes `./` function-call targets from the same and sibling files', async () => {
		const labels = await completeInProject({
			'src/pack.mcb': 'function alpha {\n\tsay a\n}\nfunction caller {\n\tfunction ./|\n}\n',
			'src/pack/util.mcb': 'function beta {\n\tsay b\n}\n',
		}, 'src/pack.mcb')
		assert.deepEqual(labels.sort(), ['./alpha', './caller', './util/beta'])
	})

	it('completes `./` targets inside a dir block, anchored at the dir', async () => {
		const labels = await completeInProject({
			'src/main.mcb':
				'function root_fn {\n\tsay r\n}\ndir tools {\n\tfunction helper {\n\t\tsay h\n\t}\n\tfunction caller {\n\t\tfunction ./|\n\t}\n}\n',
		}, 'src/main.mcb')
		assert.deepEqual(labels.sort(), ['./caller', './helper'])
	})

	it('continues command completion across `\\` line continuations', async () => {
		const src = (body: string) => ({
			'src/main.mcb': `function f {\n\t${body}\n}\n`,
		})
		const continued = await completeInProject(
			src('execute as @a \\\n\t\t|'),
			'src/main.mcb',
		)
		assert.ok(continued.includes('if'), 'offers execute subcommands')
		assert.ok(!continued.includes('say'), 'does not start a new command')

		const deeper = await completeInProject(
			src('execute as @a \\\n\t\tif score @s x matches 1 \\\n\t\t|'),
			'src/main.mcb',
		)
		assert.ok(deeper.includes('run'))
		assert.ok(!deeper.includes('say'))
	})

	it('completes `./` targets inside an execute-run block and at end of file', async () => {
		const inExec = await completeInProject({
			'src/main.mcb':
				'function alpha {\n\tsay a\n}\nfunction caller {\n\texecute as @s run {\n\t\tfunction ./|\n\t}\n}\n',
		}, 'src/main.mcb')
		assert.deepEqual(inExec.sort(), ['./alpha', './caller'])

		const atEof = await completeInProject({
			'src/main.mcb': 'function alpha {\n\tsay a\n}\nfunction caller {\n\tfunction ./|',
		}, 'src/main.mcb')
		assert.deepEqual(atEof.sort(), ['./alpha', './caller'])
	})

	it('completes `../` and `*` targets by their reachable spelling', async () => {
		const up = await completeInProject({
			'src/main.mcb':
				'function alpha {\n\tsay a\n}\ndir d {\n\tfunction caller {\n\t\tfunction ../|\n\t}\n}\n',
		}, 'src/main.mcb')
		assert.deepEqual(up, ['../alpha'])

		const abs = await completeInProject({
			'src/main.mcb':
				'function alpha {\n\tsay a\n}\ndir d {\n\tfunction caller {\n\t\tfunction *|\n\t}\n}\n',
		}, 'src/main.mcb')
		assert.deepEqual(abs.sort(), ['*alpha', '*d/caller'])
	})

	it('completes vanilla commands inside a function body via the real pipeline', async () => {
		const fresh = await completeInProject({
			'src/main.mcb': 'function t {\n\t|\n}\n',
		}, 'src/main.mcb')
		assert.ok(fresh.includes('say'), JSON.stringify(fresh))
		assert.ok(fresh.includes('execute'), 'mc-build keywords still offered')

		const args = await completeInProject({
			'src/main.mcb': 'function t {\n\texecute |\n}\n',
		}, 'src/main.mcb')
		assert.deepEqual(args.sort(), ['as', 'at', 'if', 'run', 'unless'])

		const inBlock = await completeInProject({
			'src/main.mcb': 'function t {\n\texecute as @s run {\n\t\tscoreb|\n\t}\n}\n',
		}, 'src/main.mcb')
		assert.ok(inBlock.includes('scoreboard'), JSON.stringify(inBlock))
	})

	/** Opens `main` (cursor marked by `|`) in a fresh project and returns the service, doc, node and offset. */
	async function openAt(main: string, extra: Record<string, string> = {}, file = 'src/main.mcb') {
		const offset = main.indexOf('|')
		const text = main.replace('|', '')
		const uri = `${ProjectRoot}${file}`
		const harness = await setup({
			'/root/pack.mcmeta': JSON.stringify({ pack: { pack_format: 48, description: '' } }),
			[`/root/${file}`]: text,
			...extra,
		})
		await harness.project.analyzeProject()
		await harness.project.onDidOpen(
			uri,
			file.endsWith('.mcbt') ? 'mc-build-template' : 'mc-build',
			1,
			text,
		)
		const docAndNode = await harness.project.ensureClientManagedChecked(uri)
		assert.ok(docAndNode)
		return { ...harness, ...docAndNode, offset, uri }
	}

	it('completes import paths from disk and warns on a missing one', async () => {
		const { project, service, errors, doc, node, offset, uri } = await openAt(
			'import ./gone.mcbt\nimport ../|',
			{ '/root/src/lib/t.mcbt': '', '/root/src/lib/helpers.js': '' },
			'src/ns/main.mcb',
		)
		try {
			const labels = (await service.complete(node, doc, offset)).map((i) => i.label)
			assert.deepEqual(labels.sort(), ['../', 'lib/', 'ns/'])
			assert.ok(
				messagesFor(errors, uri).includes("Can't find import “./gone.mcbt”"),
				JSON.stringify(messagesFor(errors, uri)),
			)
		} finally {
			await project.close()
		}
	})

	it('goes to the file an import names', async () => {
		const text = 'import ../lib/t.mcbt\nimport /lib/helpers.js\nimport ./gone.mcbt\n'
			+ 'function f {\n\tgreet\n}\n'
		const { project, service, doc, node } = await openAt(text, {
			'/root/src/lib/t.mcbt': 'template greet {\n\twith {\n\t}\n}\n',
			'/root/src/lib/helpers.js': '',
		}, 'src/ns/main.mcb')
		const definitionAt = async (needle: string) => {
			const found = await service.getDefinitions(node, doc, text.indexOf(needle) + 1, [
				'definition',
			])
			return found && {
				origin: text.slice(found.range.start, found.range.end),
				uris: found.locations?.map((l) => l.uri),
			}
		}
		try {
			assert.deepEqual(await definitionAt('../lib/t'), {
				origin: '../lib/t.mcbt',
				uris: [`${ProjectRoot}src/lib/t.mcbt`],
			})
			assert.deepEqual(await definitionAt('/lib/helpers'), {
				origin: '/lib/helpers.js',
				uris: [`${ProjectRoot}src/lib/helpers.js`],
			})
			assert.equal(await definitionAt('./gone'), undefined)
			assert.equal(await definitionAt('import'), undefined)
			// Symbols still answer outside import paths.
			assert.deepEqual((await definitionAt('greet\n}'))?.uris, [`${ProjectRoot}src/lib/t.mcbt`])
		} finally {
			await project.close()
		}
	})

	it('reports vanilla command errors through the pipeline', async () => {
		const { project, errors, uri } = await openAt('function t {\n\tbogus cmd\n\tsay hi\n}\n|')
		try {
			assert.ok(
				messagesFor(errors, uri).some((m) => /Expected/.test(m)),
				JSON.stringify(messagesFor(errors, uri)),
			)
		} finally {
			await project.close()
		}
	})

	it('hovers and goes to definition from a template call', async () => {
		const { project, service, doc, node, offset } = await openAt(
			'import ./t.mcbt\nfunction t {\n\tgr|eet x\n}\n',
			{ '/root/src/t.mcbt': 'template greet {\n\twith n:word {\n\t\tsay <%n%>\n\t}\n}\n' },
		)
		try {
			assert.match(
				service.getHover(node, doc, offset)?.markdown ?? '',
				/mcbuild\/template\) greet/,
			)
			const defs = await service.getSymbolLocations(node, doc, offset, ['definition'])
			assert.deepEqual(defs?.locations?.map((l) => l.uri), [`${ProjectRoot}src/t.mcbt`])
		} finally {
			await project.close()
		}
	})

	it('offers vanilla command signature help inside a function body', async () => {
		const { project, service, doc, node, offset } = await openAt(
			'function t {\n\tscoreboard |\n}\n',
		)
		try {
			assert.ok(service.getSignatureHelp(node, doc, offset)?.signatures.length)
		} finally {
			await project.close()
		}
	})

	it('links calls between .mcfunction and .mcb files both ways', async () => {
		const { project } = await setup({
			'/root/pack.mcmeta': JSON.stringify({ pack: { pack_format: 48, description: '' } }),
			'/root/src/a.mcb': 'function foo {\n\tfunction a:vanilla\n}\n',
			'/root/data/a/function/vanilla.mcfunction': 'function a:foo\n',
		})
		try {
			await project.analyzeProject()
			const fns = project.symbols.global['function'] ?? {}
			assert.deepEqual(fns['a:foo']?.reference?.map((l) => l.uri), [
				`${ProjectRoot}data/a/function/vanilla.mcfunction`,
			])
			assert.deepEqual(fns['a:vanilla']?.reference?.map((l) => l.uri), [
				`${ProjectRoot}src/a.mcb`,
			])
			assert.ok(fns['a:vanilla']?.definition?.length, 'the .mcfunction file defines a:vanilla')
		} finally {
			await project.close()
		}
	})

	it('warns on calls to undeclared functions, but not build-time targets', async () => {
		const { project, errors, uri } = await openAt(
			'function t {\n\tfunction ./missing\n\tfunction ./t\n\tfunction ./x_<%i%>\n}\n|',
		)
		try {
			const msgs = messagesFor(errors, uri)
			assert.equal(msgs.length, 1, JSON.stringify(msgs))
			assert.match(msgs[0], /main:missing/)
		} finally {
			await project.close()
		}
	})

	it('indexes generated data/ files next to mcb.config.js without analyzing them', async () => {
		const generatedUri = `${ProjectRoot}data/a/function/gen.mcfunction`
		const files = {
			'/root/pack.mcmeta': JSON.stringify({ pack: { pack_format: 48, description: '' } }),
			'/root/src/a.mcb': 'function foo {\n\tfunction a:gen\n}\n',
			'/root/data/a/function/gen.mcfunction': 'not a command\n',
		}
		const generated = await setup({ ...files, '/root/mcb.config.js': 'module.exports = {}\n' })
		try {
			await generated.project.analyzeProject()
			assert.equal(generated.errors.get(generatedUri), undefined, 'never analyzed')
			assert.deepEqual(messagesFor(generated.errors, `${ProjectRoot}src/a.mcb`), [])
			assert.ok(generated.project.symbols.global['function']?.['a:gen']?.definition?.length)
		} finally {
			await generated.project.close()
		}

		const plain = await setup(files)
		try {
			await plain.project.analyzeProject()
			assert.notDeepEqual(
				messagesFor(plain.errors, generatedUri),
				[],
				'analyzed without the marker',
			)
		} finally {
			await plain.project.close()
		}
	})

	it('reports inline and block execute errors once, without a spurious one after `run`', async () => {
		const { project, errors, uri } = await openAt(
			'function t {\n\texecute as @a run say hi\n\texecute as @a run {\n\t\tsay hi\n\t}\n}\n|',
		)
		try {
			assert.deepEqual(messagesFor(errors, uri), [])
		} finally {
			await project.close()
		}
	})

	it('resolves the explicit `template <name>` call form', async () => {
		const { project, errors, uri } = await openAt(
			'import ./t.mcbt\nfunction t {\n\ttemplate greet\n\ttemplate nope\n}\n|',
			{ '/root/src/t.mcbt': 'template greet {\n\twith {\n\t\tsay hi\n\t}\n}\n' },
		)
		try {
			assert.deepEqual(messagesFor(errors, uri), ['Unknown template “nope”'])
		} finally {
			await project.close()
		}
	})

	it('links function tags across mc-build, JSON tags and appends', async () => {
		const { project, errors, uri } = await openAt(
			'function t a:appended {\n\tfunction #a:json\n\tfunction #a:appended\n\tfunction #a:missing\n}\n|',
			{
				'/root/data/a/tags/function/json.json': JSON.stringify({ values: ['a:t'] }),
			},
		)
		try {
			const tags = project.symbols.global['tag/function'] ?? {}
			assert.ok(tags['a:json']?.definition?.length, 'JSON tag file defines a:json')
			assert.equal(tags['a:json']?.reference?.length, 1)
			const msgs = messagesFor(errors, uri)
			assert.equal(msgs.length, 1, JSON.stringify(msgs))
			assert.match(msgs[0], /a:missing/)
		} finally {
			await project.close()
		}
	})

	it('offers to add missing functions and templates where mc-build would look', async () => {
		const { project, service, doc, node } = await openAt(
			'import ./t.mcbt\nfunction t {\n\tfunction ./d/missing\n\tfunction a:other/x\n\ttemplate nope\n}\n|',
			{ '/root/src/t.mcbt': '# templates\n' },
		)
		try {
			const actions = ['./d/missing', 'a:other/x', 'nope'].flatMap((needle) => {
				const offset = doc.getText().indexOf(needle) + 2
				return service.getCodeActions(node, doc, { start: offset, end: offset })
			})
			assert.deepEqual(actions.map((a) => [a.title, a.changes]), [
				['Add function “d/missing” to main.mcb', [
					{
						type: 'append',
						uri: `${ProjectRoot}src/main.mcb`,
						text: 'function d/missing {\n}\n',
					},
				]],
				['Add function “x” to other.mcb', [
					{ type: 'append', uri: `${ProjectRoot}src/a/other.mcb`, text: 'function x {\n}\n' },
				]],
				['Add template “nope” to t.mcbt', [{
					type: 'append',
					uri: `${ProjectRoot}src/t.mcbt`,
					text: 'template nope {\n\twith {\n\t}\n}\n',
				}]],
			])
		} finally {
			await project.close()
		}
	})

	describe('#> doc blocks', () => {
		const lib =
			'#> Says hi\n# @arg name {string} Who to greet\nfunction greet {\n\t$say hi $(name) $(nope)\n}\n'
			+ '#> Old\n# @deprecated Use ./greet\nfunction old {\n}\n'
			+ '# Not a doc block\nfunction plain {\n}\n'

		it('shows the doc on hover', async () => {
			const { project, service, doc, node, offset } = await openAt(
				'function t {\n\tfunction lib:gr|eet {name:"x"}\n}\n',
				{ '/root/src/lib.mcb': lib },
			)
			try {
				const hover = service.getHover(node, doc, offset)?.markdown ?? ''
				assert.match(hover, /Says hi/)
				assert.match(hover, /`name`: `string` — Who to greet/)
			} finally {
				await project.close()
			}
		})

		it('keeps every `#>` line and `<placeholders>` on template hover', async () => {
			const { project, service, doc, node, offset } = await openAt(
				'import ./t.mcbt\nfunction t {\n\tsea|rch a 0 10 1\n}\n',
				{
					'/root/src/t.mcbt': '#> Binary searches <field>\n#> floored to <step>\n'
						+ 'template search {\n\twith field:word min:int max:int step:int {\n\t}\n}\n',
				},
			)
			try {
				const hover = service.getHover(node, doc, offset)?.markdown ?? ''
				assert.match(hover, /Binary searches \\<field>\nfloored to \\<step>/)
			} finally {
				await project.close()
			}
		})

		it('checks macro argument values against @arg types', async () => {
			const libUri = `${ProjectRoot}src/lib.mcb`
			const typed = '#> Shows a message\n# @arg msg {component} Text\n# @arg who {entity}\n'
				+ '# @arg n {int}\n# @arg bad {nope}\nfunction show {\n\t$tellraw $(who) $(msg)\n\t$say $(n) $(bad)\n}\n'
			const { project, errors, uri } = await openAt(
				'function t {\n'
					+ '\tfunction lib:show {msg:\'{"text":"hi"}\', who:"@a[tag=x]", n:3, bad:1}\n'
					+ '\tfunction lib:show {msg:\'{"text"}\', who:"@@", n:"x", bad:1}\n}\n|',
				{ '/root/src/lib.mcb': typed },
			)
			try {
				const msgs = messagesFor(errors, uri)
				assert.deepEqual(msgs.map((m) => m.replace(/: .*/, '')), [
					'“msg” should be component',
					'“who” should be entity',
					'“n” should be int',
				])
				assert.deepEqual(messagesFor(errors, libUri), [
					'Unknown type “nope”; expected a Minecraft argument type like entity, vec3 or resource:item',
				])
			} finally {
				await project.close()
			}
		})

		it('checks macro arguments and deprecation', async () => {
			const libUri = `${ProjectRoot}src/lib.mcb`
			const { project, errors, uri } = await openAt(
				'function t {\n\tfunction lib:greet {name:"x", extra:1}\n\tfunction lib:greet {}\n'
					+ '\tfunction lib:greet\n\tfunction lib:old\n\tfunction lib:plain\n}\n|',
				{ '/root/src/lib.mcb': lib },
			)
			try {
				assert.deepEqual(messagesFor(errors, uri), [
					'“lib:greet” has no macro argument “extra”',
					'Missing macro argument “name” for “lib:greet”',
					'“lib:greet” expects macro arguments: “name”',
					'“lib:old” is deprecated: Use ./greet',
				])
				assert.deepEqual(messagesFor(errors, libUri), [
					"Macro argument “nope” isn't declared with @arg",
				])
			} finally {
				await project.close()
			}
		})
	})

	describe('template signatures', () => {
		const templates = '#> Moves a score\n# @param target Who to move\ntemplate move {\n'
			+ '\twith target:word amount:int {\n\t\tsay a\n\t}\n'
			+ '\twith target:word rest:raw {\n\t\tsay b\n\t}\n}\n'

		it('lists overloads on hover', async () => {
			const { project, service, doc, node, offset } = await openAt(
				'import ./t.mcbt\nfunction t {\n\tmo|ve @s 1\n}\n',
				{ '/root/src/t.mcbt': templates },
			)
			try {
				const hover = service.getHover(node, doc, offset)?.markdown ?? ''
				assert.match(
					hover,
					/```mc-build\nmove target:word amount:int\nmove target:word rest:raw\n```/,
				)
				assert.match(hover, /`target` — Who to move/)
			} finally {
				await project.close()
			}
		})

		it('highlights the parameter being typed', async () => {
			const { project, service, doc, node, offset } = await openAt(
				'import ./t.mcbt\nfunction t {\n\tmove @s |\n}\n',
				{ '/root/src/t.mcbt': templates },
			)
			try {
				const help = service.getSignatureHelp(node, doc, offset)
				assert.deepEqual(
					help?.signatures.map((
						s,
					) => [s.label, s.activeParameter, s.parameters[0].documentation]),
					[
						['move target:word amount:int', 1, 'Who to move'],
						['move target:word rest:raw', 1, 'Who to move'],
					],
				)
				assert.equal(help?.signatures[0].documentation, 'Moves a score')
			} finally {
				await project.close()
			}
		})
	})

	describe('scripts', () => {
		it('flags REPEAT calls whose literal arguments fit no overload', async () => {
			const { project, errors, uri } = await openAt(
				'function t {\n\tREPEAT(1, 2, 3, 4) as i {\n\t\tsay <%i%>\n\t}\n'
					+ "\tREPEAT('a') as i {\n\t}\n\tREPEAT(-1, 1) as i {\n\t}\n"
					+ '\tREPEAT([1, 2]) as i {\n\t}\n\tREPEAT(config.n) as i {\n\t}\n}\n|',
			)
			try {
				assert.deepEqual(messagesFor(errors, uri), [
					'Invalid arguments for REPEAT (number, number, number, number)',
					'Invalid arguments for REPEAT (string)',
				])
			} finally {
				await project.close()
			}
		})

		it('completes globals, template params and loop variables', async () => {
			const labels = await completeInProject({
				'src/t.mcbt':
					'template t {\n\twith count:int {\n\t\tREPEAT(1, 2) as i {\n\t\t\tsay <%c|%>\n\t\t}\n\t}\n}\n',
			}, 'src/t.mcbt')
			for (const name of ['count', 'i', 'REPEAT', 'config', 'isMacro']) {
				assert.ok(labels.includes(name), `${name} in ${JSON.stringify(labels)}`)
			}
			assert.ok(!labels.includes('emit'), 'emit is only in <%% %%>')

			const fields = await completeInProject({
				'src/t.mcb': 'function t {\n\tsay <%config.|%>\n}\n',
			}, 'src/t.mcb')
			assert.ok(fields.includes('internalScoreboardName'), JSON.stringify(fields))
		})
	})

	describe('typed template params', () => {
		const templates = 'template move {\n'
			+ '\t#> Gives an item\n\t# @param item {resource:item}\n\t# @param n {nope}\n'
			+ '\twith give item:word n:int {\n\t\tsay <%item%>\n\t}\n'
			+ '\t#> Teleports somewhere\n\t# @param target {entity} Who\n\t# @param pos {vec3}\n'
			+ '\twith target:word pos:raw {\n\t\ttp <%target%> <%pos%>\n\t}\n}\n'

		it('checks arguments against @param types', async () => {
			const templatesUri = `${ProjectRoot}src/t.mcbt`
			const { project, errors, uri } = await openAt(
				'import ./t.mcbt\nfunction t {\n\tmove @s ~ ~ ~\n\tmove @s 1 2\n'
					+ '\tmove <%who%> 1 2 3\n\tmove give minecraft:stone 1\n\tmove give Stone! 1\n}\n|',
				{ '/root/src/t.mcbt': templates },
			)
			try {
				const msgs = messagesFor(errors, uri)
				assert.equal(msgs.length, 2, JSON.stringify(msgs))
				assert.match(msgs[0], /^“pos” should be vec3: /)
				assert.match(msgs[1], /^“item” should be resource:item: /)
				assert.deepEqual(messagesFor(errors, templatesUri), [
					'Unknown type “nope”; expected a Minecraft argument type like entity, vec3 or resource:item',
				])
			} finally {
				await project.close()
			}
		})

		it("checks arguments against Utility's @param types", async () => {
			const utilityTemplates = 'template ease {\n'
				+ '\t#> Eases\n\t# @param kind {utility:template_easing}\n'
				+ '\t# @param span {utility:template_time_range}\n\t# @param bad {utility:nope}\n'
				+ '\twith kind:word span:word bad:word {\n\t\tsay <%kind%>\n\t}\n}\n'
			const templatesUri = `${ProjectRoot}src/u.mcbt`
			const { project, errors, uri } = await openAt(
				'import ./u.mcbt\nfunction t {\n\tease smooth 1s..2s x\n\tease fast 5..1 x\n}\n|',
				{ '/root/src/u.mcbt': utilityTemplates },
			)
			try {
				const msgs = messagesFor(errors, uri)
				assert.equal(msgs.length, 2, JSON.stringify(msgs))
				assert.match(msgs[0], /^“kind” should be utility:template_easing: /)
				assert.match(msgs[1], /^“span” should be utility:template_time_range: /)
				assert.deepEqual(
					messagesFor(errors, templatesUri).map((m) => m.slice(0, 28)),
					['Unknown type “utility:nope”;'],
				)
			} finally {
				await project.close()
			}
		})

		it("shows each overload's doc and param types in signature help", async () => {
			const { project, service, doc, node, offset } = await openAt(
				'import ./t.mcbt\nfunction t {\n\tmove |\n}\n',
				{ '/root/src/t.mcbt': templates },
			)
			try {
				const help = service.getSignatureHelp(node, doc, offset)
				assert.deepEqual(
					help?.signatures.map((s) => [s.documentation, s.parameters[0].documentation]),
					[['Gives an item', undefined], ['Teleports somewhere', '`entity` — Who']],
				)
			} finally {
				await project.close()
			}
		})
	})

	describe('template imports', () => {
		const files = {
			'/root/src/t.mcbt': 'template greet {\n\twith {\n\t\tsay hi\n\t}\n}\n',
			// Template bodies may use the caller's templates, which can't be known here.
			'/root/src/u.mcbt': 'template wave {\n\twith {\n\t\tgreet\n\t}\n}\n',
		}

		it("flags templates whose file isn't imported", async () => {
			const { project, errors, uri } = await openAt('function t {\n\tgreet\n}\n|', files)
			try {
				assert.deepEqual(messagesFor(errors, uri), ["Template “greet” isn't imported"])
				assert.deepEqual(messagesFor(errors, `${ProjectRoot}src/u.mcbt`), [])
			} finally {
				await project.close()
			}
		})

		it("offers to import the template's file", async () => {
			const { project, service, doc, node, offset } = await openAt(
				'import ./u.mcbt\nfunction t {\n\tgr|eet\n}\n',
				files,
			)
			try {
				const actions = service.getCodeActions(node, doc, { start: offset, end: offset })
				assert.deepEqual(actions.map((a) => [a.title, a.changes]), [[
					'Import “./t.mcbt”',
					[{ type: 'edit', range: { start: 16, end: 16 }, text: 'import ./t.mcbt\n' }],
				]])
			} finally {
				await project.close()
			}
		})

		it('completes templates from other files and imports them', async () => {
			const { project, doc, node, offset } = await openAt('function t {\n\tgr|\n}\n', files)
			try {
				const items = coreCompleter.file(
					node,
					CompleterContext.create(project as never, { doc, offset }),
				)
				const greet = items.find((i) => i.label === 'greet')
				assert.equal(greet?.detail, 'mc-build template (import ./t.mcbt)')
				assert.deepEqual(greet?.additionalEdits, [
					{ range: { start: 0, end: 0 }, text: 'import ./t.mcbt\n' },
				])
			} finally {
				await project.close()
			}
		})

		it('only sees templates defined in directly imported files', async () => {
			const { project, errors, uri } = await openAt(
				'import ./u.mcbt\nfunction t {\n\twave\n\tgreet\n}\n|',
				{ ...files, '/root/src/u.mcbt': 'import ./t.mcbt\n' + files['/root/src/u.mcbt'] },
			)
			try {
				assert.deepEqual(messagesFor(errors, uri), ["Template “greet” isn't imported"])
			} finally {
				await project.close()
			}
		})
	})

	/** Renames at `|` in main.mcb and returns every file's new text, or the refusal. */
	async function renameAt(
		main: string,
		newName: string,
		extra: Record<string, string> = {},
		file?: string,
	): Promise<Record<string, string> | string | undefined> {
		const { project, service, doc, node, offset } = await openAt(main, extra, file)
		try {
			const target = await service.getRenameTarget(node, doc, offset)
			if (typeof target !== 'object') {
				return target
			}
			const result = await target.rename(newName)
			if (typeof result === 'string') {
				return result
			}
			const texts: Record<string, string> = {}
			for (const { doc: d, edits } of result) {
				let text = d.getText()
				for (const e of [...edits].sort((a, b) => b.range.start - a.range.start)) {
					text = text.slice(0, e.range.start) + e.text + text.slice(e.range.end)
				}
				texts[d.uri.replace(ProjectRoot, '')] = text
			}
			return texts
		} finally {
			await project.close()
		}
	}

	describe('rename', () => {
		it('renames a function in every spelling, leaving `^N` alone', async () => {
			const result = await renameAt('function t {\n\tfunction a:f|oo\n}\n', 'bar', {
				'/root/src/a.mcb': 'function foo {\n\tfunction ^0\n\tfunction *foo\n}\n'
					+ 'clock tick 1t {\n\tfunction ./foo\n}\n',
				'/root/data/a/function/v.mcfunction': 'function a:foo\n',
			})
			assert.deepEqual(result, {
				'src/main.mcb': 'function t {\n\tfunction a:bar\n}\n',
				'src/a.mcb': 'function bar {\n\tfunction ^0\n\tfunction *bar\n}\n'
					+ 'clock tick 1t {\n\tfunction ./bar\n}\n',
				'data/a/function/v.mcfunction': 'function a:bar\n',
			})
		})

		it('renames templates, function tags and tag appends', async () => {
			assert.deepEqual(
				await renameAt(
					'import ./t.mcbt\nfunction t {\n\tgre|et\n\ttemplate greet\n}\n',
					'wave',
					{
						'/root/src/t.mcbt': 'template greet {\n\twith {\n\t}\n}\n',
					},
				),
				{
					'src/main.mcb': 'import ./t.mcbt\nfunction t {\n\twave\n\ttemplate wave\n}\n',
					'src/t.mcbt': 'template wave {\n\twith {\n\t}\n}\n',
				},
			)
			assert.deepEqual(
				await renameAt(
					'tag function ho|oks {\n}\nfunction t main:hooks {\n\tfunction #./hooks\n}\n',
					'events',
				),
				{
					'src/main.mcb':
						'tag function events {\n}\nfunction t main:events {\n\tfunction #./events\n}\n',
				},
			)
		})

		it('renames a template param in its overload, leaving shadows and properties alone', async () => {
			const template = (cursor: string, name: string) =>
				`template greet {\n\t#> Hi\n\t# @param ${name} {entity} Target\n\twith ${name}:word {\n`
				+ `\t\tsay <%${cursor}%>\n\t\tREPEAT(1, 2) as who {\n\t\t\tsay <%who%>\n\t\t}\n`
				+ `\t\tIF (${name}) {\n\t\t\tsay <%${name}.name%> <%obj.who%>\n\t\t}\n\t}\n`
				+ '\twith who:raw {\n\t\tsay <%who%>\n\t}\n}\n'
			const result = await renameAt(template('w|ho', 'who'), 'target', {}, 'src/t.mcbt')
			assert.deepEqual(result, { 'src/t.mcbt': template('target', 'target') })
		})

		it('renames a REPEAT variable from its declaration', async () => {
			const loop = (decl: string, name: string) =>
				`function t {\n\tREPEAT(1, 3) as ${decl} {\n\t\tsay <%${name} * 2%>\n\t}\n}\n`
			assert.deepEqual(await renameAt(loop('|i', 'i'), 'n'), { 'src/main.mcb': loop('n', 'n') })
		})

		it('renames a macro argument across its body, doc and call sites', async () => {
			const lib = (name: string) =>
				`#> Show\n# @arg ${name} {string} Text\nfunction show {\n\t$say $(${name})\n\t$say $(${name}) $(other)\n}\n`
			const main = (key: string, name: string) =>
				`function t {\n\tfunction lib:show {${key}:"x", other:1}\n\tfunction lib:show {"${name}":1, other:2}\n}\n`
			const result = await renameAt(main('ms|g', 'msg'), 'text', {
				'/root/src/lib.mcb': lib('msg'),
			})
			assert.deepEqual(result, {
				'src/lib.mcb': lib('text'),
				'src/main.mcb': main('text', 'text'),
			})
		})

		it('finds local names from every place they appear', async () => {
			const placeholder = async (text: string, file = 'src/main.mcb', extra = {}) => {
				const { project, service, doc, node, offset } = await openAt(text, extra, file)
				try {
					const target = await service.getRenameTarget(node, doc, offset)
					return typeof target === 'object' ? target.placeholder : target
				} finally {
					await project.close()
				}
			}
			const fn = (a: string, b: string) =>
				`#> Show\n# @arg ${a} Text\nfunction show {\n\t$say $(${b})\n}\n`
			assert.equal(await placeholder(fn('ms|g', 'msg')), 'msg')
			assert.equal(await placeholder(fn('msg', 'ms|g')), 'msg')
			const tmpl = (a: string, b: string) =>
				`template t {\n\t#> T\n\t# @param ${a}\n\twith ${b}:word {\n\t\tsay <%who%>\n\t}\n}\n`
			assert.equal(await placeholder(tmpl('w|ho', 'who'), 'src/t.mcbt'), 'who')
			assert.equal(await placeholder(tmpl('who', 'w|ho'), 'src/t.mcbt'), 'who')
			// A script global on a template call line isn't the template.
			assert.equal(
				await placeholder(
					'import ./t.mcbt\nfunction f {\n\tt <%con|fig%>\n}\n',
					'src/main.mcb',
					{
						'/root/src/t.mcbt': tmpl('who', 'who'),
					},
				),
				undefined,
			)
		})

		it('renames a dir and every path spelled through it', async () => {
			const main = (def: string, dir = def) =>
				`dir ${def} {\n\tfunction foo {\n\t\tfunction ./bar\n\t}\n\tfunction bar {\n\t}\n}\n`
				+ `function t {\n\tfunction ./${dir}/foo\n\tfunction main:${dir}/bar\n\tfunction *${dir}/foo\n}\n`
				+ 'function tools/foo2 {\n}\nfunction u {\n\tfunction ./tools/foo2\n}\n'
			const result = await renameAt(main('to|ols', 'tools'), 'kit', {
				'/root/src/b.mcb': 'function x {\n\tfunction main:tools/foo\n}\n',
			})
			assert.deepEqual(result, {
				'src/main.mcb': main('kit'),
				'src/b.mcb': 'function x {\n\tfunction main:kit/foo\n}\n',
			})
		})

		it("skips generated copies and refuses what it can't rename", async () => {
			const generated = await renameAt('function fo|o {\n}\n', 'bar', {
				'/root/mcb.config.js': '',
				'/root/data/main/function/foo.mcfunction': '',
			})
			assert.deepEqual(generated, { 'src/main.mcb': 'function bar {\n}\n' })

			const fileDefined = await renameAt('function t {\n\tfunction a:v|an\n}\n', 'x', {
				'/root/data/a/function/van.mcfunction': '',
			})
			assert.match(String(fileDefined), /is defined by the file .*van\.mcfunction/)
			assert.match(
				String(await renameAt('function fo|o {\n}\n', 'Bad Name')),
				/isn't a valid name/,
			)
			assert.match(
				String(await renameAt('function t {\n\tfunction ^|0\n}\n', 'x')),
				/by position/,
			)
		})
	})

	describe('data files', () => {
		const schema = 'dispatch minecraft:resource[advancement] to struct {\n'
			+ '\tparent?: string,\n'
			+ '\tcriteria: struct { [string]: struct { trigger: ("tick" | "location") } },\n'
			+ '\trewards?: struct { experience?: int },\n'
			+ '}\n'
		const completeJson = (body: string) =>
			completeInProject({
				'schema.mcdoc': schema,
				'src/a.mcb': `function f {\n\tsay hi\n}\nadvancement a {\n${body}\n}\n`,
			}, 'src/a.mcb')

		it('completes JSON keys instead of mc-build keywords', async () => {
			assert.deepEqual(await completeJson('\t|'), ['parent', 'criteria', 'rewards'])
			assert.deepEqual(await completeJson('\t"cr|"'), ['parent', 'criteria', 'rewards'])
			assert.deepEqual(await completeJson('\t"parent": "x",\n\t|'), ['criteria', 'rewards'])
			assert.deepEqual(await completeJson('\t"rewards": {|}'), ['experience'])
		})

		/** The source an item replaces and the snippet it inserts, keyed by label. */
		const editsAt = async (body: string) => {
			const content = `advancement a {\n${body}\n}\n`
			const items = await completeItemsInProject({
				'schema.mcdoc': schema,
				'src/a.mcb': content,
			}, 'src/a.mcb')
			const clean = content.replace('|', '')
			return Object.fromEntries(items.map((i) => [i.label, {
				replaces: clean.slice(i.range.start, i.range.end),
				insert: i.insertText,
				retrigger: !!i.retrigger,
				...(i.replacesRange ? {} : { insertOnly: true }),
			}]))
		}

		it('completes keys from an unquoted word, replacing it', async () => {
			const edits = await editsAt('\tcr|')
			assert.deepEqual(Object.keys(edits), ['parent', 'criteria', 'rewards'])
			assert.deepEqual(edits['criteria'], {
				replaces: 'cr',
				insert: 'criteria: {$1}',
				retrigger: false,
			})
			assert.deepEqual(Object.keys(await editsAt('\t"parent": "x",\n\tcr|')), [
				'criteria',
				'rewards',
			])
		})

		it('replaces both auto-closed quotes when completing a key', async () => {
			assert.deepEqual((await editsAt('\t"|"'))['criteria'], {
				replaces: '""',
				insert: '"criteria": {$1}',
				retrigger: false,
			})
		})

		it('opens completion on a new line only inside JSON bodies', async () => {
			const labels = async (content: string) =>
				(await completeItemsInProject(
					{ 'schema.mcdoc': schema, 'src/a.mcb': content },
					'src/a.mcb',
					'\n',
				))
					.map((i) => i.label)
			assert.deepEqual(await labels('advancement a {\n\t|\n}\n'), [
				'parent',
				'criteria',
				'rewards',
			])
			assert.deepEqual(await labels('function f {\n\tsay hi\n\t|\n}\n'), [])
		})

		it('types `json <folder>` bodies by a custom resource category', async () => {
			registerCustomResources(
				ConfigService.merge(VanillaConfig, {
					env: { customResources: { 'custom_content/item': { category: 'utility:item' } } },
				}),
			)
			const labels = await completeInProject({
				'schema.mcdoc':
					'dispatch minecraft:resource[utility:item] to struct { stats?: int, tool?: int }\n',
				'src/a.mcb': 'json custom_content/item thing {\n\t|\n}\n',
			}, 'src/a.mcb')
			assert.deepEqual(labels, ['stats', 'tool'])
		})

		it('inserts a value placeholder by type, and a comma before the next pair', async () => {
			const edits = await editsAt('\t|\n\t"criteria": {}')
			assert.deepEqual(edits['parent'], {
				replaces: '',
				insert: 'parent: "$1",',
				retrigger: true,
			})
			const rewards = await editsAt('\t"rewards": {\n\t\t|\n\t}')
			assert.deepEqual(rewards['experience'], {
				replaces: '',
				insert: 'experience: ${1:0}',
				retrigger: false,
			})
		})

		it('replaces an unquoted word with a typed value', async () => {
			const edits = await editsAt(
				'\t"criteria": {\n\t\t"t": {\n\t\t\t"trigger": ti|\n\t\t}\n\t}',
			)
			assert.deepEqual(edits['tick'], { replaces: 'ti', insert: 'tick', retrigger: false })
		})

		it('completes enum values inside quotes, replacing the whole string', async () => {
			const trigger = (value: string) =>
				editsAt(`\t"criteria": {\n\t\t"t": {\n\t\t\t"trigger": ${value}\n\t\t}\n\t}`)
			for (const [value, replaces] of [['"|"', '""'], ['"ti|"', '"ti"'], ['"|', '"']]) {
				const edits = await trigger(value)
				assert.deepEqual(Object.keys(edits), ['tick', 'location'], value)
				assert.deepEqual(edits['tick'], { replaces, insert: '"tick"', retrigger: false }, value)
			}
		})

		it('picks placeholders through dispatchers and version-gated unions', async () => {
			const items = await completeItemsInProject({
				'schema.mcdoc': 'dispatch minecraft:resource[predicate] to struct {\n'
					+ '\tvehicle?: minecraft:sub[[%key]],\n'
					+ '\tflags?: minecraft:sub[[%key]],\n'
					+ '\tgated?: (#[until="1.20"] int | #[since="1.20"] struct {}),\n'
					+ '}\n'
					+ 'dispatch minecraft:sub[vehicle] to struct { a?: int }\n'
					+ 'dispatch minecraft:sub[flags] to [int]\n',
				'src/a.mcb': 'predicate p {\n\t|\n}\n',
			}, 'src/a.mcb')
			assert.deepEqual(items.map((i) => i.insertText), [
				'vehicle: {$1}',
				'flags: [$1]',
				'gated: {$1}',
			])
		})

		it('type-checks relaxed JSON, skipping `<% %>` and IF/ELSE duplicates', async () => {
			const uri = `${ProjectRoot}src/a.mcb`
			const { project, errors } = await setup({
				'/root/schema.mcdoc': schema,
				'/root/src/a.mcb': 'advancement a {\n'
					+ '\tcriteria: { t: { trigger: tick } }\n'
					+ '\tIF (x) {\n\t\tparent: "a"\n\t} ELSE {\n\t\tparent: "b"\n\t}\n'
					+ '\trewards: { experience: <% 5 %> }\n'
					+ '\t<%k%>: 1\n'
					+ '\tbogus: 1\n'
					+ '}\n',
			})
			try {
				await project.analyzeProject()
				const messages = messagesFor(errors, uri)
				assert.equal(messages.length, 1, JSON.stringify(messages))
				assert.match(messages[0], /bogus/)
			} finally {
				await project.close()
			}
		})

		it('lets a `<% %>` key or entry stand in for a missing required key', async () => {
			const missing = async (body: string) => {
				const uri = `${ProjectRoot}src/a.mcb`
				const { project, errors } = await setup({
					'/root/schema.mcdoc': schema,
					'/root/src/a.mcb': `advancement a {\n${body}\n}\n`,
				})
				try {
					await project.analyzeProject()
					return messagesFor(errors, uri).filter((m) => /criteria/.test(m)).length
				} finally {
					await project.close()
				}
			}
			assert.equal(await missing('\tparent: "x"'), 1)
			assert.equal(await missing('\t<% spread %>'), 0)
			assert.equal(await missing('\t"crit<%x%>": {}'), 0)
			assert.equal(await missing('\tre_<%x%>: {}'), 1)
			assert.equal(await missing('\tparent: <%x%>'), 1)
		})

		it('quotes keys and values only where mc-build needs it', async () => {
			const items = await completeItemsInProject({
				'schema.mcdoc': 'dispatch minecraft:resource[predicate] to struct {\n'
					+ '\t"minecraft:id"?: int,\n'
					+ '\tplain?: ("tick" | "minecraft:x" | "true"),\n'
					+ '}\n',
				'src/a.mcb': 'predicate p {\n\tplain: tick\n\t|\n}\n',
			}, 'src/a.mcb')
			assert.deepEqual(items.map((i) => i.insertText), ['"minecraft:id": ${1:0}'])
			const values = await completeItemsInProject({
				'schema.mcdoc': 'dispatch minecraft:resource[predicate] to struct {\n'
					+ '\tplain?: ("tick" | "minecraft:x" | "true"),\n'
					+ '}\n',
				'src/a.mcb': 'predicate p {\n\tplain: |\n}\n',
			}, 'src/a.mcb')
			assert.deepEqual(values.map((i) => i.insertText), ['tick', '"minecraft:x"', '"true"'])
			const numberLike = await completeItemsInProject({
				'schema.mcdoc': 'dispatch minecraft:resource[predicate] to struct {\n'
					+ '\tplain?: ("1st" | "-x" | ".x" | "_ok"),\n'
					+ '}\n',
				'src/a.mcb': 'predicate p {\n\tplain: |\n}\n',
			}, 'src/a.mcb')
			assert.deepEqual(numberLike.map((i) => i.insertText), ['"1st"', '"-x"', '".x"', '_ok'])
		})

		it('completes typed JSON values', async () => {
			assert.deepEqual(
				await completeJson('\t"criteria": {\n\t\t"t": {\n\t\t\t"trigger": |\n\t\t}\n\t}'),
				['tick', 'location'],
			)
		})
	})

	describe('Utility variables', () => {
		const pack = (body: string) => `function t {\n${body}\n}\n`
		const defs = '\tvariable global add int score 0\n\tvariable global add string label x\n'

		it('binds `variable … add` as a definition and every other use as a reference', async () => {
			const { project, uri, errors } = await openAt(
				pack(defs + '\tvariable global get int score\n\t% say %(global.int.score)'),
			)
			try {
				const score = project.symbols.global['utility/variable/global']?.['score']
				assert.equal(score?.definition?.length, 1)
				assert.equal(score?.reference?.length, 2)
				assert.deepEqual(
					messagesFor(errors, uri).filter((m) => /variable|placeholder/i.test(m)),
					[],
				)
			} finally {
				await project.close()
			}
		})

		it('keeps global and entity variables of one name apart', async () => {
			const { project } = await openAt(
				pack(
					'\tvariable global add int x 0\n\tvariable entity add int x 0\n\t% say %(int.x)',
				),
			)
			try {
				const global = project.symbols.global['utility/variable/global']?.['x']
				const entity = project.symbols.global['utility/variable/entity']?.['x']
				assert.equal(global?.reference?.length ?? 0, 0)
				assert.equal(entity?.reference?.length, 1)
			} finally {
				await project.close()
			}
		})

		it('renames a variable from its definition, a command or a placeholder, across files', async () => {
			const other = {
				'/root/src/other.mcb': pack(
					'\tvariable global get int score\n\t% say %(global.int.score)',
				),
			}
			const body = pack(defs + '\tvariable global get int score\n\t% say %(global.int.score)')
			for (const marked of ['add int sc|ore 0', 'get int sc|ore\n\t% say', 'int.sc|ore)']) {
				const text = body.replace(marked.replace('|', ''), marked)
				const result = await renameAt(text, 'points', other)
				assert.equal(typeof result, 'object', marked)
				const texts = result as Record<string, string>
				assert.equal(texts['src/main.mcb']?.includes('score'), false, marked)
				assert.equal(texts['src/other.mcb']?.includes('score'), false, marked)
				assert.equal(texts['src/main.mcb']?.includes('%(global.int.points)'), true, marked)
			}
		})

		it('leaves the variable of another scope alone', async () => {
			const result = await renameAt(
				pack('\tvariable global add int x| 0\n\tvariable entity add int x 0'),
				'y',
			) as Record<string, string>
			assert.match(result['src/main.mcb'], /global add int y 0/)
			assert.match(result['src/main.mcb'], /entity add int x 0/)
		})

		it('warns when a variable is used as another type than it was added as', async () => {
			const { project, uri, errors } = await openAt(
				pack(defs + '\t% say %(global.string.score) %(global.int.score)'),
			)
			try {
				const messages = messagesFor(errors, uri).filter((m) => /Variable/.test(m))
				assert.equal(messages.length, 1, JSON.stringify(messages))
				assert.match(messages[0], /“score” is a int, not a string/)
			} finally {
				await project.close()
			}
		})

		it('links variables used inside placeholder math, so they rename too', async () => {
			const result = await renameAt(
				pack(defs + '\t% say %{(global.int.sc|ore) + 1}'),
				'points',
			) as Record<string, string>
			assert.match(result['src/main.mcb'], /add int points 0/)
			assert.match(result['src/main.mcb'], /\(global\.int\.points\) \+ 1/)
		})

		it('completes the options of a selector inside a placeholder', async () => {
			const { project, service, doc, node, offset } = await openAt(
				pack('\t% say %@e[typ|'),
			)
			try {
				const labels = (await service.complete(node, doc, offset)).map((i) => i.label)
				assert.ok(labels.includes('type'), JSON.stringify(labels))
			} finally {
				await project.close()
			}
		})

		it('leaves the placeholders after `run placeholder` to the command that runs them', async () => {
			const { project, uri, errors } = await openAt(
				pack('\t% execute if function a run placeholder say %(nope)'),
			)
			try {
				const warnings = messagesFor(errors, uri).filter((m) => /nope/.test(m))
				assert.equal(warnings.length, 1, JSON.stringify(warnings))
			} finally {
				await project.close()
			}
		})

		it('checks the shape of repeat', async () => {
			const bad = await openAt(pack('\t% say %(repeat{x}:"a") %(repeat{2}:a)'))
			try {
				const messages = messagesFor(bad.errors, bad.uri).filter((m) => /repeat/.test(m))
				assert.equal(messages.length, 2, JSON.stringify(messages))
			} finally {
				await bad.project.close()
			}
			const good = await openAt(pack('\t% say %(repeat{%{1+1}}:"a") %(repeat{3}:"=")'))
			try {
				assert.deepEqual(messagesFor(good.errors, good.uri).filter((m) => /repeat/.test(m)), [])
			} finally {
				await good.project.close()
			}
		})

		it('refuses a name Utility would read as something else', async () => {
			const result = await renameAt(pack('\tvariable global add int x| 0'), 'a.b')
			assert.equal(typeof result, 'string')
		})

		it('completes declared variables in commands and, by type, in placeholders', async () => {
			const labels = async (text: string) => {
				const { project, service, doc, node, offset } = await openAt(text)
				try {
					return (await service.complete(node, doc, offset)).map((i) => i.label)
				} finally {
					await project.close()
				}
			}
			assert.deepEqual(
				(await labels(pack(defs + '\tvariable global get int |'))).filter((l) =>
					['score', 'label'].includes(l)
				).sort(),
				['score'],
			)
			assert.deepEqual(await labels(pack(defs + '\t% say %(global.int.|')), ['score'])
			assert.deepEqual(await labels(pack(defs + '\t% say %(global.string.|')), ['label'])
		})
	})

	describe('NBT in placeholder commands', () => {
		const schema =
			'dispatch minecraft:entity[pig] to struct { Tags?: [string], Silent?: boolean }\n'
		const execute = {
			type: 'literal',
			children: {
				run: { type: 'literal', redirect: [] },
				positioned: {
					type: 'literal',
					children: {
						pos: { type: 'argument', parser: 'minecraft:vec3', redirect: ['execute'] },
					},
				},
				summon_nbt: {
					type: 'literal',
					children: {
						summon_nbt_type: {
							type: 'argument',
							parser: 'minecraft:resource_location',
							children: {
								summon_nbt_data: {
									type: 'argument',
									parser: 'minecraft:nbt_compound_tag',
									executable: true,
									redirect: ['execute'],
								},
							},
						},
					},
				},
			},
		}
		const utilityTree = withUtilityCommands(
			applyMigrations(
				{ type: 'root', children: { execute } } as never,
				{ major: 90, minor: 0 },
				[
					{ id: '25w41a', data_pack_version: 70, data_pack_version_minor: 0 },
					{ id: '26.4-snapshot-8', data_pack_version: 100, data_pack_version_minor: 0 },
				] as never,
			) as never,
		) as never
		const labels = async (body: string) =>
			(await completeItemsInProject(
				{
					'schema.mcdoc': schema,
					'src/a.mcb': `function f {\n${body}\n}\n`,
				},
				'src/a.mcb',
				undefined,
				utilityTree,
			)).map((i) => i.label)
		const command = 'execute run % execute positioned ~ ~-1000 ~ summon_nbt pig'

		it('completes the entity NBT of `summon_nbt` inside a placeholder', async () => {
			assert.deepEqual(await labels(`\t${command} { | }`), ['Tags', 'Silent'])
		})

		it('completes before a trailing `run {` block', async () => {
			assert.deepEqual(await labels(`\t${command} { | } run {\n\t\tsay hi\n\t}`), [
				'Tags',
				'Silent',
			])
		})

		it('completes across `\\` continuations and placeholders in strings', async () => {
			const body =
				`\t${command} { \\\n\t\tTags: ['%(player_uuid)'], \\\n\t\t| \\\n\t} run {\n\t\tsay hi\n\t}`
			assert.deepEqual(await labels(body), ['Silent'])
		})
	})
})
