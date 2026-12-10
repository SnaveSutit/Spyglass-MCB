import { classifyKey } from '@spyglassmc/java-edition/lib/mcfunction/parser/placeholderKeys.js'
import { checkMath } from '@spyglassmc/java-edition/lib/mcfunction/parser/placeholderMath.js'
import {
	balancedEnd,
	scanPlaceholders,
	topLevelCommas,
} from '@spyglassmc/java-edition/lib/mcfunction/parser/placeholderScan.js'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

const slices = (text: string) => scanPlaceholders(text).map((s) => text.slice(s.start, s.end))

describe('placeholder scanner', () => {
	it('finds keys, math and selector placeholders', () => {
		assert.deepEqual(slices('say %(a) %{1+2} %@p(b) %@e[type=pig]{1}'), [
			'%(a)',
			'%{1+2}',
			'%@p(b)',
			'%@e[type=pig]{1}',
		])
	})

	it('keeps nested placeholders inside the outer span', () => {
		assert.deepEqual(slices('x %(random=1..%(player_count)) y'), ['%(random=1..%(player_count))'])
	})

	it('treats other uses of % as text', () => {
		assert.deepEqual(slices('25% % <%x%> %> 100%'), [])
		assert.deepEqual(slices('a<%(b)'), [])
	})

	it('skips brackets inside quotes', () => {
		assert.deepEqual(slices('%(replace:{")"}{a}{b})'), ['%(replace:{")"}{a}{b})'])
	})

	it('reports what is missing from an unclosed placeholder', () => {
		const [span] = scanPlaceholders('say %(a')
		assert.equal(span.problem?.type, 'unclosed')
		assert.equal(span.end, 7)
		assert.deepEqual(span.problem && 'expected' in span.problem && span.problem.expected, ')')
	})

	it('reports a closer that does not match', () => {
		const [span] = scanPlaceholders('%(a]')
		assert.equal(span.problem?.type, 'mismatch')
	})

	it('reports a selector that is cut short or has the wrong letter', () => {
		assert.equal(scanPlaceholders('%@')[0].problem?.type, 'selector-incomplete')
		assert.equal(scanPlaceholders('%@s ')[0].problem?.type, 'selector-incomplete')
		assert.equal(scanPlaceholders('%@x(a)')[0].problem?.type, 'selector-letter')
		assert.equal(scanPlaceholders('%@s[type=pig](a)')[0].problem, undefined)
	})

	it('finds the end of a balanced group', () => {
		assert.deepEqual(balancedEnd('(a(b)c)d', 0), { end: 7 })
		assert.deepEqual(balancedEnd('(a', 0), { problem: 'unclosed', offset: 2, expected: ')' })
	})

	it('finds the commas outside brackets and quotes', () => {
		const text = 'a,(b,c),"d,e",f'
		assert.deepEqual(topLevelCommas(text, 0, text.length), [1, 7, 13])
	})
})

const mathIssues = (text: string) =>
	checkMath(text, 0, text.length).filter((i) => i.kind !== 'key').map((i) => i.kind)

describe('placeholder math', () => {
	it('accepts the documented syntax', () => {
		for (
			const text of [
				'1+2',
				'(entity_x)+5',
				'sqrt((entity_x)^2 + (entity_z)^2)',
				'|(entity_x)-3|',
				'-(entity_y) * 2',
				'(score:{@s}{kills}) * 10',
				'(entity_x)+1, (entity_y), (entity_z)+1',
				'(entity_x) r=0.5',
				'(entity_y) rf=1',
				'(block_id)x',
				'%(player_count) + 1',
				'2^3^2',
				'min(1, 2, (entity_x))',
				'max((entity_x)+1,3) r=1',
				'clamp((entity_x), 0..10)',
				'clamp((entity_x)=..5)',
				'clamp(1..5, (entity_y)), 2',
				'clamp(3, 1.5..)',
			]
		) {
			assert.deepEqual(mathIssues(text), [], text)
		}
	})

	it('rejects broken expressions', () => {
		assert.deepEqual(mathIssues('1+'), ['expected-operand'])
		assert.deepEqual(mathIssues('1 2'), ['unexpected'])
		assert.deepEqual(mathIssues('foo(1)'), ['unknown-function'])
		assert.deepEqual(mathIssues('(1+2'), ['unclosed'])
		assert.deepEqual(mathIssues('|1+2'), ['unclosed'])
		assert.deepEqual(mathIssues('1, , 2'), ['expected-operand'])
		assert.deepEqual(mathIssues('min(1,)'), ['expected-operand'])
		assert.deepEqual(mathIssues('max(1'), ['unclosed'])
		assert.deepEqual(mathIssues('clamp(1, 2)'), ['unexpected'])
		assert.deepEqual(mathIssues('clamp(1..2)'), ['unexpected'])
		assert.deepEqual(mathIssues('clamp(1..2, 3..4)'), ['unexpected'])
	})

	it('flags a rounding step that is missing or not above 0', () => {
		assert.deepEqual(mathIssues('1 r=0'), ['rounding-step'])
		assert.deepEqual(mathIssues('1 rf=x'), ['rounding-step'])
		assert.deepEqual(mathIssues('1 rc=0.5'), [])
	})

	it('hands `(key)` values back to be checked', () => {
		const issues = checkMath('(entity_x)+(nope)', 0, 17).filter((i) => i.kind === 'key')
		assert.deepEqual(issues.map((i) => i.text), ['entity_x', 'nope'])
	})
})

describe('placeholder keys', () => {
	it('knows the documented keys', () => {
		for (
			const key of [
				'entity_x',
				'target_entity_z',
				'blockstates.facing',
				'slot_weapon.mainhand',
				'slot-namespaceless_container.3',
				'global.int.game.score',
				'int.x',
				'score:{@s}{kills}',
				'random=1..16',
				'nbt.Pos[1]',
				'cursor_x{top_left}',
				'twitch_chat_count:',
				'key.key.jump',
			]
		) {
			assert.ok(classifyKey(key), key)
		}
	})

	it('does not know what Utility would not resolve', () => {
		for (const key of ['nope', 'entity_w', 'twitch_chat_count', 'slot_armor.hand', 'score:']) {
			assert.equal(classifyKey(key), undefined, key)
		}
	})

	it('marks the key that is always zero', () => {
		assert.equal(classifyKey('custom_model_data:weapon.mainhand')?.quirk, 'always-zero')
	})
})
