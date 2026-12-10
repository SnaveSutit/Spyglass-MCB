import { completeAt } from '@spyglassmc/java-edition/lib/mcfunction/completer/placeholder.js'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

const labels = (prefix: string) => completeAt(prefix)?.items.map((i) => i.label) ?? []

describe('placeholder completion', () => {
	it('offers the kinds of placeholder after a lone %', () => {
		assert.deepEqual(labels('say hi %'), ['(', '{', '@'])
		assert.equal(completeAt('say 25 % 4'), undefined)
	})

	it('offers keys that match what is typed', () => {
		const result = completeAt('say %(entity_b')!
		assert.equal(result.from, 6)
		assert.deepEqual(labels('say %(entity_b'), [
			'entity_block_x',
			'entity_block_y',
			'entity_block_z',
		])
		assert.equal(result.items[0].insertText, 'entity_block_x)')
	})

	it('offers prefixes that need an argument without closing', () => {
		const score = completeAt('%(sco')!.items.find((i) => i.label === 'score:')
		assert.equal(score?.insertText, 'score:')
	})

	it('offers selector letters, then what can follow the selector', () => {
		assert.deepEqual(labels('%@'), ['a', 'p', 's', 'e', 'r', 'n'])
		assert.deepEqual(labels('%@p'), ['[', '(', '{'])
		assert.deepEqual(labels('%@p[type=pig]'), ['(', '{'])
	})

	it('offers mob_count only after a selector', () => {
		assert.equal(labels('%(mob').includes('mob_count'), false)
		assert.equal(labels('%@e(mob').includes('mob_count'), true)
	})

	it('completes the groups of score and scoreboard_list', () => {
		assert.equal(completeAt('%(score:{')?.argument, 'score_holder')
		assert.equal(completeAt('%(score:{@s}{')?.argument, 'objective')
		assert.deepEqual(labels('%(scoreboard_list:{'), ['name', 'score'])
		assert.deepEqual(
			labels('%(cursor_x{to'),
			['top_left', 'top', 'top_right'].filter((l) => l.startsWith('to')),
		)
	})

	it('offers functions, rounding options and keys inside math', () => {
		assert.deepEqual(labels('%{sq'), ['sqrt'])
		assert.deepEqual(labels('%{cl'), ['clamp'])
		assert.deepEqual(labels('%{(entity_x) r'), ['r', 'rf', 'rc'])
		assert.equal(labels('%{(entity_x)+(entity_y').includes('entity_yaw'), true)
	})

	it('completes inside a placeholder nested in another', () => {
		const result = completeAt('%(random=1..%(player_c')!
		assert.deepEqual(result.items.map((i) => i.label), ['player_count'])
		assert.equal(result.from, 14)
	})

	it('offers nothing once the placeholder is closed', () => {
		assert.equal(completeAt('say %(entity_x) '), undefined)
		assert.equal(completeAt('say %(entity_x)'), undefined)
	})
})
