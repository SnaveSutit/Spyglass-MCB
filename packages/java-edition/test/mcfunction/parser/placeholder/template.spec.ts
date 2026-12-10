import * as core from '@spyglassmc/core'
import { mockProjectData } from '@spyglassmc/core/test/utils.ts'
import { argument } from '@spyglassmc/java-edition/lib/mcfunction/parser/index.js'
import { setPlaceholderTree } from '@spyglassmc/java-edition/lib/mcfunction/parser/placeholder.js'
import { withUtilityCommands } from '@spyglassmc/java-edition/lib/mcfunction/tree/utility.js'
import * as mcf from '@spyglassmc/mcfunction'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TextDocument } from 'vscode-languageserver-textdocument'
import { tree as stubTree } from '../../../mcbuild/parser/utils.ts'

const tree = withUtilityCommands(stubTree)

function parse(text: string) {
	setPlaceholderTree(tree)
	const project = mockProjectData({ ctx: { loadedVersion: '1.21.5' } })
	const ctx = core.ParserContext.create(project, {
		doc: TextDocument.create('', 'mcfunction', 0, text),
	})
	const node = mcf.entry(tree, argument, {})(new core.Source(text), ctx) as core.AstNode
	return { node, errors: ctx.err.dump() }
}

const messages = (text: string) => parse(text).errors.map((e) => e.message)

function collect(node: core.AstNode, type: string, into: core.AstNode[] = []): core.AstNode[] {
	if (node.type === type) {
		into.push(node)
	}
	node.children?.forEach((child) => collect(child, type, into))
	return into
}

describe('/% and /placeholder', () => {
	it('accepts a command with placeholders where values go', () => {
		for (
			const text of [
				'% say hi',
				'placeholder say I am at %(entity_block_x) %(entity_block_y)',
				'% scoreboard players set %(player_name) kills %(entity_block_x)',
				'% scoreboard players set @s kills %{(entity_x)+5}',
				'% scoreboard players set %@p(player_name) kills %@e[type=pig](mob_count)',
				'% scoreboard players set @s kills %(random=1..16)',
				'% scoreboard players set @s kills %{sqrt((entity_x)^2) r=0.5}',
				'% say %{(entity_x)+1, (entity_y), (entity_z)+1}',
				'% say %(random=1..%(player_count))',
			]
		) {
			assert.deepEqual(messages(text), [], text)
		}
	})

	it('puts the placeholders back where the stand-ins were', () => {
		const { node } = parse('% scoreboard players set %(player_name) kills 5')
		const placeholders = collect(node, 'mcfunction:utility_placeholder') as {
			range: core.Range
		}[]
		assert.equal(placeholders.length, 1)
		assert.deepEqual(placeholders[0].range, { start: 25, end: 39 })
		assert.equal(collect(node, 'symbol').length, 1, 'only `kills` is a symbol')
	})

	it('still reports errors in the command around placeholders', () => {
		assert.equal(messages('% scoreboard players set %(player_name) kills five').length > 0, true)
		assert.equal(messages('% notacommand %(entity_x)').length > 0, true)
	})

	it('warns about keys Utility does not resolve', () => {
		const { errors } = parse('% say %(nope)')
		assert.equal(errors.length, 1)
		assert.equal(errors[0].severity, core.ErrorSeverity.Warning)
		assert.deepEqual(errors[0].range, { start: 8, end: 12 })
	})

	it('warns about a Twitch count without its colon', () => {
		assert.match(messages('% say %(twitch_chat_count)')[0], /colon/)
	})

	it('reports an unclosed placeholder at its start', () => {
		const { errors } = parse('% say %(entity_x')
		assert.equal(errors.length, 1)
		assert.equal(errors[0].severity, core.ErrorSeverity.Error)
		assert.equal(errors[0].range.start, 6)
	})

	it('reports bad math', () => {
		assert.equal(messages('% say %{1+}').length, 1)
		assert.equal(messages('% say %{foo(1)}').length, 1)
	})

	it('reports a selector letter that is not one of apsern', () => {
		assert.equal(messages('% say %@x(player_name)').length, 1)
	})

	it('does not take mc-build interpolation for a placeholder', () => {
		assert.deepEqual(messages('% say a<%x%>b'), [])
	})

	it('links the score holder and objective of a score placeholder', () => {
		const { node, errors } = parse('% say %(score:{@s}{kills}) and %(score:{#total}{points})')
		assert.deepEqual(errors.map((e) => e.message), [])
		const symbols = collect(node, 'symbol') as unknown as { value: string }[]
		assert.deepEqual(symbols.map((s) => s.value).sort(), ['#total', 'kills', 'points'])
	})

	it('reports a score placeholder without both groups, and one without an objective', () => {
		assert.equal(messages('% say %(score:{@s})').length, 1)
		assert.equal(messages('% say %(score:{@s}{})').length, 1)
	})

	it('checks the selector of a selector placeholder', () => {
		assert.deepEqual(messages('% say %@e[type=minecraft:pig,distance=..5](player_name)'), [])
		assert.equal(messages('% say %@e[distance=](player_name)').length > 0, true)
	})

	it('checks the bounds of random and the anchor of a cursor key', () => {
		assert.equal(messages('% say %(random=a..5)').length, 1)
		assert.deepEqual(messages('% say %(random=-1.5..%(player_count))'), [])
		assert.equal(messages('% say %(cursor_x{middle})').length, 1)
		assert.deepEqual(messages('% say %(cursor_x{top_left})'), [])
	})

	it('checks the kind of a scoreboard list', () => {
		assert.deepEqual(messages('% say %(scoreboard_list:{name}{kills}{0})'), [])
		assert.equal(messages('% say %(scoreboard_list:{rank}{kills}{0})').length, 1)
		assert.equal(messages('% say %(scoreboard_list:{name}{kills}{first})').length, 1)
	})
})

describe('placeholder key formats', () => {
	const valid = [
		'%(remove:{a}{banana})',
		'%(remove: {a} {banana})',
		'%(replace:{a}{b}{banana})',
		'%(replace:|a|{b}{a})',
		'%(replace_list:{banana}[{a}{b}][{n}{m}])',
		'%(replace_list:{banana})',
		'%(locate_x:{minecraft:village})',
		'%(locate_y:{#village}, {plains})',
		'%(stopwatch:lodestone:round)',
		'%(stopwatch_seconds:"golf")',
		'%(timer:mm:ss:{120})',
		'%(timer:hh:mm:ss:{(score:{@s}{t}) / 20})',
		'%(timer:minutes:seconds:{5})',
		'%(random_limited={1..10}{3,4})',
		'%(random_limited={1..10}{})',
		'%(random_list=a,b,c)',
		'%(item:{"variable":"int.charges","location":{"type":"entity","slot":"weapon.mainhand"}})',
		'%(item:{"variable":"int.charges","location":{"type":"self"}})',
		'%(twitch_message_up:1)',
		'%(twitch_chatter_name:0)',
		'%(lowercase:Hello)',
	]
	const invalid: [text: string, count?: number][] = [
		['%(remove:{a})'],
		['%(remove:{a}{b}{c})'],
		['%(remove:a)'],
		['%(replace:{a}{b})'],
		['%(replace:|a{b}{c})'],
		['%(replace:|a|{b})'],
		['%(replace_list:{v}{a}{b})'],
		['%(replace_list:{v}[{a}])'],
		['%(replace_list:v)'],
		['%(locate_x:{})'],
		['%(locate_x:{A B})'],
		['%(locate_x:{a}{b}{c})'],
		['%(stopwatch:Bad Id)'],
		['%(timer:mm:ss)'],
		['%(timer:{5})', 0],
		['%(random_limited={1..10})'],
		['%(random_limited={1-10}{2})'],
		['%(random_limited={1..x}{2,y})', 2],
		['%(random_list=)'],
		['%(item:{"variable":"charges","location":{"type":"self"}})'],
		['%(item:{"variable":"int.c","location":{"type":"entity"}})'],
		['%(item:{"variable":"int.c","location":{"type":"nope"}})'],
		['%(item:oops)'],
		['%(twitch_message_up:0)'],
		['%(twitch_username_down:x)'],
	]

	it('accepts the documented shapes', () => {
		for (const key of valid) {
			assert.deepEqual(
				messages(`% say ${key}`).filter((m) => !/Unknown placeholder key/.test(m)),
				[],
				key,
			)
		}
	})

	it('reports shapes that Utility would not resolve', () => {
		for (const [key, count = 1] of invalid) {
			assert.equal(messages(`% say ${key}`).length, count, key)
		}
	})

	it('warns about an unknown timer field instead of failing', () => {
		const { errors } = parse('% say %(timer:mm:xx:{5})')
		assert.equal(errors.length, 1)
		assert.equal(errors[0].severity, core.ErrorSeverity.Warning)
	})
})

describe('selector placeholders', () => {
	it('links the variables a selector filters on', () => {
		const { node, errors } = parse(
			'% say %@e[int={coins=5..},string={mode="a"},variable={a.b=1}](mob_count)',
		)
		assert.deepEqual(errors, [])
		const names = (collect(node, 'mcfunction:utility_variable') as unknown as {
			value: string
			valueType: string
		}[]).map((v) => `${v.valueType}:${v.value}`)
		assert.deepEqual(
			names,
			['int:coins', 'string:mode'],
			'a dotted path is a tree, not a variable',
		)
	})

	it('accepts a block lookup by offset, and only after a selector', () => {
		for (
			const text of [
				'% say %@s{(block_id) y-1}',
				'% say %@s{(block_id) x1, y-1, z2}',
				'% say %@s{(block_id)y, z%(player_count)}',
			]
		) {
			assert.deepEqual(messages(text), [], text)
		}
		assert.notDeepEqual(messages('% say %{(block_id) y-1}'), [])
		assert.notDeepEqual(messages('% say %@s{(block_id) y-}'), [])
	})
})
