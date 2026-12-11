import * as core from '@spyglassmc/core'
import { mockProjectData } from '@spyglassmc/core/test/utils.ts'
import { argument } from '@spyglassmc/java-edition/lib/mcfunction/parser/index.js'
import * as json from '@spyglassmc/json'
import * as nbt from '@spyglassmc/nbt'
import assert from 'node:assert'
import { describe, it } from 'node:test'
import { TextDocument } from 'vscode-languageserver-textdocument'

interface Case {
	type: string
	properties?: Record<string, unknown>
	valid?: string[]
	invalid?: string[]
}

/** Parses `text` as `type`; `ok` means no errors and the whole text was read. */
function parse(type: string, text: string, properties: Record<string, unknown> = {}) {
	const project = mockProjectData({ ctx: { loadedVersion: '1.21.5' } })
	json.getInitializer()(project)
	nbt.initialize(project)
	const parser = argument({ type: 'argument', argument: { type, ...properties } }, [])!
	const src = new core.Source(text)
	const ctx = core.ParserContext.create(project, {
		doc: TextDocument.create('', '', 0, text),
	})
	const result = parser(src, ctx)
	const errors = ctx.err.dump().map((e) => e.message)
	return {
		ok: result !== core.Failure && errors.length === 0 && !src.canRead(),
		errors,
		rest: src.readRemaining(),
	}
}

const Cases: Case[] = [
	{
		type: 'utility:template_easing',
		valid: [
			'linear',
			'Linear',
			'easeinquad',
			'ease_in_out_quartic',
			'elastic',
			'bounce_out',
			'backinout',
		],
		invalid: ['bounce_in_out', 'ease_in', 'fast'],
	},
	{ type: 'utility:template_none_or_all', valid: ['NONE', 'ALL'], invalid: ['none', 'all'] },
	{ type: 'utility:template_direction_noall', valid: ['left', 'forward'], invalid: ['all'] },
	{ type: 'utility:template_fall_damage_mode', valid: ['true', 'GAMERULE'], invalid: ['reset'] },
	{
		type: 'utility:template_opacity',
		valid: ['0', '255', '0%', '100%'],
		invalid: ['256', '101%', '-1', 'a'],
	},
	{
		type: 'utility:template_proportion',
		valid: ['0.25', '25%', '.7%', '%"x"%'],
		invalid: ['%"x"', 'a'],
	},
	{
		type: 'utility:template_radians',
		valid: ['1', '90deg', '1.5rad'],
		invalid: ['1kmh', '90 deg'],
	},
	{
		type: 'utility:template_velocity',
		valid: ['1', '5kmh', '20mph', '1bps', '1bpt', '%"1"%bps'],
		invalid: ['1deg'],
	},
	{
		type: 'utility:template_signed_time',
		valid: ['0', '20t', '-20t', '1s', '-1.5s', '1d'],
		invalid: ['--1s', '1x'],
	},
	{
		type: 'utility:template_time_or_infinite',
		valid: ['infinite', 'Infinite', '5s', '10'],
		invalid: ['inf', 'x'],
	},
	{
		type: 'utility:template_time_range',
		valid: ['1', '20t', '1s', '1..5', '20t..40t', '1s..3s'],
		invalid: ['5..1', '1..', '..5', '1..2..3', '3s..20t'],
	},
	{
		type: 'utility:template_health_spec',
		valid: ['20', '..20', '1..10', '50%', '25%..', '..75%', '10%..90%'],
		invalid: ['a', '..'],
	},
	{
		type: 'utility:template_advancedcolor',
		valid: ['red', '#FFFFFF', '#00ff7a'],
		invalid: ['#FFF', '#GGGGGG', 'FFFFFF', 'notacolor'],
	},
	{
		type: 'utility:template_offset_vec3',
		valid: ['~ ~ ~ ^ ^ ^', '1 2 3 ^1 ^ ^-2', '~ ~ ~'],
		invalid: ['^ ^ ^ ^ ^ ^', '~ ~'],
	},
	{
		type: 'utility:template_uv',
		valid: ['FULL', '0 0 1 1', '0.5 0.5 .5 .25'],
		invalid: ['full', '0 0 1', 'a b c d'],
	},
	{
		type: 'utility:template_paint_uv',
		valid: ['0 0 16 16', '8 8 8 8'],
		invalid: ['-1 0 1 1', '0 0 0 1', '0 0 1 0', '0.5 0 1 1'],
	},
	{
		type: 'utility:template_command',
		valid: ['()', '(say "hi!")', '(as shooter, at hitPosition: tp @s ~ ~.3 ~)', '(a (b) c)'],
		invalid: ['say hi', '(unclosed', '(a (b)'],
	},
	{
		type: 'utility:template_delayed_char',
		valid: ['a', 'space', 'SPACE', '"x"'],
		invalid: ['ab', '""'],
	},
	{
		type: 'utility:template_operation_symbol',
		valid: ['+=', '><', '=', '"%="'],
		invalid: ['==', '+'],
	},
	{
		type: 'utility:template_block_filter',
		valid: ['stone', 'minecraft:stone', '!stone', '#minecraft:logs', '!#logs'],
		invalid: ['', '!'],
	},
	{
		type: 'utility:setblock_state',
		valid: ['stone', 'stone,diamond_block', 'oak_log[axis=y],stone'],
		invalid: ['stone,', ',stone'],
	},
	{
		type: 'utility:block_selector_multiple',
		valid: [
			'@b',
			'@b[limit=5]',
			'@b[distance=..5,sort=nearest,type=stone]',
			'@b[type=!#minecraft:logs,block_states=[lit=true]]',
			'@b[x=1,y=2,dx=3]',
			'@b[collide=true]',
			'@b[collide=false,type=stone,sort=nearest]',
			'@e[type=cow]',
			'@s',
		],
		invalid: [
			'@b[limit=0]',
			'@b[sort=up]',
			'@b[wat=1]',
			'@b[limit=1,limit=2]',
			'@b[limit=1',
			'@b[collide=maybe]',
		],
	},
	{ type: 'utility:block_selector_single', valid: ['@b[limit=1]', '@p'], invalid: ['@b[sort=x]'] },
	{
		type: 'utility:setblock_position',
		valid: ['~ ~ ~', '1 2 3', '@b[type=stone]'],
		invalid: ['@b[bad=1]'],
	},
	{
		type: 'minecraft:block_pos',
		valid: ['~ ~ ~', '1 2 3', '@b', '@b[type=stone]'],
		invalid: ['@b[bad=1]'],
	},
	{
		type: 'utility:template_1d_rot',
		valid: ['0', '~', '~5', '~-5', '%"x"%'],
		invalid: ['^', 'a'],
	},
	{ type: 'utility:template_roll', valid: ['0', '~', '~-5'], invalid: ['^'] },
	{
		type: 'utility:template_texturepath',
		valid: ['stone', 'ns:path/a.png'],
		invalid: ['Bad Name'],
	},
	{ type: 'utility:template_url', valid: ['https://example.com/a.png'], invalid: [''] },
	{
		type: 'minecraft:vec3',
		valid: [
			'~ ~ ~',
			'%"x"% 2 3',
			'1 %{"text":"a b"}% 3',
			'%"x"% %"y"% %"z"%',
			'^ ^ ^%"z"%',
			'~%"x"% 2 3',
		],
		invalid: ['%"x" 2 3', '1 2', '~ ^ %"z"%', '^ ^ %"z"%'],
	},
	{ type: 'minecraft:block_pos', valid: ['%"x"% 64 %"z"%'], invalid: ['1.5 64 2'] },
	{ type: 'minecraft:column_pos', valid: ['%"x"% 5'], invalid: ['%"x"%'] },
	{
		type: 'minecraft:entity',
		valid: [
			'@e[self=true]',
			'@a[op=false]',
			'@e[bounds=..5]',
			'@e[bounds=1..5,self=false]',
			'@e[variable={a.b=1..,c=..2.5}]',
			'@e[float={speed=0.5..}]',
			'@e[int={count=3,deep.path=1..2}]',
			'@e[bool={alive=true,dead=false}]',
			'@e[string={name=abc,title="two words"}]',
			'@e[int={}]',
		],
		invalid: [
			'@e[self=maybe]',
			'@e[bounds=-1..5]',
			'@e[bounds=1..5,bounds=2]',
			'@e[int={a=1.5}]',
			'@e[bool={a=1}]',
			'@e[float=1]',
			'@e[variable={a 1}]',
			'@e[nope=1]',
		],
	},
	{
		type: 'minecraft:entity',
		properties: { single_result: true, players_only: true },
		valid: ['Steve', '@p', '@s', '00000000-0000-0000-0000-000000000001'],
		invalid: ['@e', '@e[type=cow]', '@a'],
	},
	{ type: 'minecraft:integer', valid: ['5', '%"x"%', '%{"text":"y"}%'], invalid: ['%"x"'] },
	{ type: 'minecraft:time', properties: { min: 0 }, valid: ['5s', '%"x"%'], invalid: ['x'] },
]

describe('utility argument parsers', () => {
	for (const { type, properties, valid = [], invalid = [] } of Cases) {
		describe(type, () => {
			for (const text of valid) {
				it(`accepts '${text}'`, () => {
					const { ok, errors, rest } = parse(type, text, properties)
					assert.ok(ok, `errors: ${JSON.stringify(errors)}, left over: '${rest}'`)
				})
			}
			for (const text of invalid) {
				it(`rejects '${text}'`, () => {
					assert.ok(!parse(type, text, properties).ok)
				})
			}
		})
	}

	it('leaves other vanilla types alone', () => {
		assert.ok(!parse('minecraft:bool', '%"x"%').ok)
	})
})
