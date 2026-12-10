import * as core from '@spyglassmc/core'
import { localeQuote, localize } from '@spyglassmc/locales'
import { balancedEnd } from './placeholderScan.js'

/*
 * The shapes of the keys that take structured arguments, from Utility's `PlaceholderEngine`.
 * Where a value is a nested placeholder it isn't known yet, so it's accepted as is.
 */

/** Reports against offsets in the line's text. */
export type Report = (
	message: string,
	start: number,
	end: number,
	severity?: core.ErrorSeverity,
) => void

interface Group {
	start: number
	end: number
}

interface Groups {
	found: Group[]
	/** Where the groups stop, after any spaces. */
	rest: number
}

const Warning = core.ErrorSeverity.Warning

const NumberText = /^[-+]?(?:\d+\.?\d*|\.\d+)$/
const Integer = /^[-+]?\d+$/
const ResourceId = /^#?(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/
const TimerFields = ['h', 'hh', 'm', 'mm', 's', 'ss', 't', 'tt']
const ItemLocations = ['self', 'item', 'entity', 'block']

/** The `{…}` groups from `from`, with only spaces (and one comma if `comma`) between them. */
function braceGroups(text: string, from: number, to: number, comma = false): Groups {
	const found: Group[] = []
	let pos = from
	let commas = 0
	for (;;) {
		while (pos < to && (/\s/.test(text[pos]) || (comma && text[pos] === ',' && commas++ < 1))) {
			pos++
		}
		if (text[pos] !== '{' || pos >= to) {
			break
		}
		const close = balancedEnd(text.slice(0, to), pos)
		if ('problem' in close) {
			break
		}
		found.push({ start: pos + 1, end: close.end - 1 })
		pos = close.end
		commas = 0
	}
	return { found, rest: pos }
}

const slice = (text: string, group: Group) => text.slice(group.start, group.end)
const isKnown = (value: string) => value.includes('%')

/** `prefix{a}{b}`: exactly `count` groups and nothing else. */
function exactGroups(
	text: string,
	from: number,
	end: number,
	count: number,
	comma = false,
): Group[] | undefined {
	const { found, rest } = braceGroups(text, from, end, comma)
	return found.length === count && rest >= end ? found : undefined
}

type Check = (
	text: string,
	from: number,
	to: number,
	report: Report,
	start: number,
) => void

function badFormat(report: Report, start: number, to: number, shape: string) {
	report(localize('expected', shape), start, to)
}

function checkRemove(text: string, from: number, to: number, report: Report, start: number) {
	if (!exactGroups(text, from, to, 2)) {
		badFormat(report, start, to, '{text}{value}')
	}
}

function checkReplace(text: string, from: number, to: number, report: Report, start: number) {
	let at = from
	while (at < to && /\s/.test(text[at])) {
		at++
	}
	const expected = text[at] === '|' ? '|find|{with}{value}' : '{find}{with}{value}'
	if (text[at] === '|') {
		const close = text.indexOf('|', at + 1)
		if (close < 0 || close >= to) {
			return badFormat(report, start, to, expected)
		}
		at = close + 1
	} else {
		const first = braceGroups(text, at, to)
		return first.found.length === 3 && first.rest >= to
			? undefined
			: badFormat(report, start, to, expected)
	}
	if (!exactGroups(text, at, to, 2)) {
		badFormat(report, start, to, expected)
	}
}

function checkReplaceList(text: string, from: number, to: number, report: Report, start: number) {
	const shape = '{value}[{find}{with}]…'
	const first = braceGroups(text, from, to).found[0]
	if (!first || text.slice(from, first.start - 1).trim() !== '') {
		return badFormat(report, start, to, shape)
	}
	let at = first.end + 1
	for (;;) {
		while (at < to && /\s/.test(text[at])) {
			at++
		}
		if (at >= to) {
			return
		}
		const close = text[at] === '[' ? text.indexOf(']', at) : -1
		if (close < 0 || close >= to || !exactGroups(text, at + 1, close, 2)) {
			return badFormat(report, start, to, shape)
		}
		at = close + 1
	}
}

function checkLocate(text: string, from: number, to: number, report: Report, start: number) {
	const found = braceGroups(text, from, to, true)
	if (found.found.length < 1 || found.found.length > 2 || found.rest < to) {
		return badFormat(report, start, to, '{structure} or {structure}{room}')
	}
	for (const group of found.found) {
		const id = slice(text, group).trim()
		if (!isKnown(id) && !ResourceId.test(id)) {
			report(
				localize('mcfunction.parser.utility.placeholder.not-an-id', localeQuote(id)),
				group.start,
				Math.max(group.end, group.start + 1),
			)
		}
	}
}

function checkStopwatch(text: string, from: number, to: number, report: Report) {
	let id = text.slice(from, to).trim()
	if (id.length >= 2 && id.startsWith('"') && id.endsWith('"')) {
		id = id.slice(1, -1)
	}
	if (!isKnown(id) && !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(id)) {
		report(
			localize('mcfunction.parser.utility.placeholder.not-an-id', localeQuote(id)),
			from,
			Math.max(to, from + 1),
		)
	}
}

/** `timer:<format>:{seconds}`: an unknown format isn't an error for Utility, it shows `mm:ss`. */
function checkTimer(text: string, from: number, to: number, report: Report, start: number) {
	const open = text.indexOf('{', from)
	const close = open < 0 || open >= to ? undefined : balancedEnd(text.slice(0, to), open)
	if (!close || 'problem' in close || close.end < to) {
		return badFormat(report, start, to, 'timer:<format>:{seconds}')
	}
	const format = text.slice(from, open).replace(/:$/, '')
	if (format === '' || isKnown(format)) {
		return
	}
	const normalized = format.toLowerCase()
		.replace('hours', 'hh').replace('minutes', 'mm').replace('seconds', 'ss').replace(
			'ticks',
			'tt',
		)
	const unknown = normalized.split(':').find((field) => !TimerFields.includes(field))
	if (unknown !== undefined) {
		report(
			localize('mcfunction.parser.utility.placeholder.timer-format', localeQuote(unknown)),
			from,
			Math.max(open, from + 1),
			Warning,
		)
	}
}

function checkRandomLimited(text: string, from: number, to: number, report: Report, start: number) {
	const groups = exactGroups(text, from, to, 2)
	if (!groups) {
		return badFormat(report, start, to, '{a..b}{skipped,…}')
	}
	const [range, skipped] = groups
	const dots = slice(text, range).indexOf('..')
	if (dots < 0) {
		return badFormat(report, range.start, Math.max(range.end, range.start + 1), 'a..b')
	}
	const values: Group[] = [
		{ start: range.start, end: range.start + dots },
		{ start: range.start + dots + 2, end: range.end },
	]
	if (slice(text, skipped).trim() !== '') {
		let at = skipped.start
		for (const entry of slice(text, skipped).split(',')) {
			values.push({ start: at, end: at + entry.length })
			at += entry.length + 1
		}
	}
	for (const group of values) {
		const value = slice(text, group).trim()
		if (!isKnown(value) && !NumberText.test(value)) {
			report(
				localize('mcfunction.parser.utility.placeholder.not-a-number', localeQuote(value)),
				group.start,
				Math.max(group.end, group.start + 1),
			)
		}
	}
}

function checkRandomList(text: string, from: number, to: number, report: Report) {
	if (text.slice(from, to).trim() === '') {
		report(localize('mcfunction.parser.utility.placeholder.empty-list'), from, from + 1)
	}
}

/** `item:{"variable":"<type>.<path>","location":{"type":…}}` */
function checkItem(text: string, from: number, to: number, report: Report, start: number) {
	const body = text.slice(from, to).trim()
	if (isKnown(body)) {
		return
	}
	const shape = '{"variable":"<type>.<path>","location":{…}}'
	let json: unknown
	try {
		json = JSON.parse(body)
	} catch {
		return badFormat(report, start, to, shape)
	}
	const { variable, location } = (json ?? {}) as Record<string, unknown>
	if (typeof variable !== 'string' || !/^(?:float|int|bool|string)\.[\w.+-]+$/.test(variable)) {
		return badFormat(report, start, to, shape)
	}
	const type = (location as Record<string, unknown> | undefined)?.['type']
	if (typeof type !== 'string' || !ItemLocations.includes(type)) {
		return report(localize('expected', ItemLocations), start, to)
	}
	const slot = (location as Record<string, unknown>)['slot']
	if (type !== 'self' && type !== 'item' && slot === undefined) {
		report(localize('mcfunction.parser.utility.placeholder.item-slot', type), start, to)
	}
}

/** `twitch_message_up:<n>` and the like: `n` is 1 or more, for the names 0 or more. */
function twitchIndex(min: number): Check {
	return (text, from, to, report) => {
		const value = text.slice(from, to).trim()
		if (value === '' || isKnown(value)) {
			return
		}
		if (!Integer.test(value) || parseInt(value) < min) {
			report(
				localize('mcfunction.parser.utility.placeholder.twitch-index', min, localeQuote(value)),
				from,
				Math.max(to, from + 1),
			)
		}
	}
}

const Formats: [prefix: string, check: Check][] = [
	['remove:', checkRemove],
	['replace_list:', checkReplaceList],
	['replace:', checkReplace],
	['locate_x:', checkLocate],
	['locate_y:', checkLocate],
	['locate_z:', checkLocate],
	['stopwatch_seconds:', checkStopwatch],
	['stopwatch_ticks:', checkStopwatch],
	['stopwatch_days:', checkStopwatch],
	['stopwatch:', checkStopwatch],
	['timer:', checkTimer],
	['random_limited=', checkRandomLimited],
	['random_list=', checkRandomList],
	['item:', checkItem],
	['twitch_username_up:', twitchIndex(1)],
	['twitch_username_down:', twitchIndex(1)],
	['twitch_message_up:', twitchIndex(1)],
	['twitch_message_down:', twitchIndex(1)],
	['twitch_chatter_name:', twitchIndex(0)],
	['twitch_viewer_name:', twitchIndex(0)],
]

/**
 * Checks the shape of the key at `text[start..end]` if it's one that has one. Returns whether
 * it did, so the caller knows the key was handled.
 */
export function checkKeyFormat(
	text: string,
	start: number,
	end: number,
	report: Report,
): boolean {
	const body = text.slice(start, end)
	const format = Formats.find(([prefix]) => body.startsWith(prefix))
	if (!format) {
		return false
	}
	format[1](text, start + format[0].length, end, report, start)
	return true
}
