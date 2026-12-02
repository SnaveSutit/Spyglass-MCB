import type * as core from '@spyglassmc/core'
import { TypeDefSymbolData } from '../../binder/index.js'
import type {
	EnumType,
	LiteralType,
	LongType,
	McdocType,
	NumericType,
	NumericTypeKind,
	ParallelIndices,
	StringType,
	StructTypePairField,
} from '../../type/index.js'
import { handleAttributes, shouldKeepAccordingToAttributeFilters } from '../attribute/index.js'
import type { SimplifiedMcdocType } from '../checker/index.js'

export type SimpleCompletionField = {
	key: string
	field: core.DeepReadonly<StructTypePairField>
	/** The kind of value the field takes, when it's known before a value exists. */
	valueKind?: ValueKind
}

/** A value's kind as formats tell values apart; tuples count as lists. */
export type ValueKind =
	| 'boolean'
	| 'string'
	| 'struct'
	| 'list'
	| 'byte_array'
	| 'int_array'
	| 'long_array'
	| NumericTypeKind

export interface McdocCompleterContext extends core.CompleterContext {
	requireCanonical?: boolean
}

export function getFields(
	typeDef: core.DeepReadonly<SimplifiedMcdocType>,
	ctx: McdocCompleterContext,
): SimpleCompletionField[] {
	switch (typeDef.kind) {
		case 'union':
			const allFields = new Map<string, SimpleCompletionField>()
			for (const member of typeDef.members) {
				for (const field of getFields(member, ctx)) {
					allFields.set(field.key, field)
				}
			}
			return [...allFields.values()]
		case 'struct':
			return typeDef.fields.flatMap((field): SimpleCompletionField[] => {
				if (typeof field.key === 'string') {
					return [{ key: field.key, field }]
				}
				if (
					field.key.kind === 'string'
					|| (field.key.kind === 'literal' && field.key.value.kind === 'string')
					|| (field.key.kind === 'enum' && field.key.enumKind === 'string')
				) {
					const ans = getStringCompletions(field.key, ctx)
					if (ans.length > 0) {
						return ans.map(c => ({ key: c.value, field }))
					}
				}
				if (field.key.kind === 'literal') {
					return [{ key: `${field.key.value.value}`, field }]
				}
				if (field.key.kind === 'string') {
					return getStringCompletions(field.key, ctx)
						.map(c => ({ key: c.value, field }))
				}
				return getValues(field.key, ctx)
					.map(c => ({ key: c.value, field }))
			}).map(f => ({ ...f, valueKind: getValueKind(f.field.type, ctx, f.key) }))
		default:
			return []
	}
}

/**
 * The kind of value `typeDef` takes. Follows references, and dispatchers indexed
 * statically or by `[[%key]]`. `undefined` when it's unknown or the possible types disagree.
 */
function getValueKind(
	typeDef: core.DeepReadonly<McdocType>,
	ctx: McdocCompleterContext,
	key: string,
	depth = 0,
): ValueKind | undefined {
	// A small cap guards against self-referencing types.
	if (depth > 8) {
		return undefined
	}
	const common = (types: readonly core.DeepReadonly<McdocType>[]) => {
		const kinds = new Set(
			types
				.filter(t => shouldKeepAccordingToAttributeFilters(t.attributes, ctx))
				.map(t => getValueKind(t, ctx, key, depth + 1)),
		)
		return kinds.size === 1 ? [...kinds][0] : undefined
	}
	switch (typeDef.kind) {
		case 'boolean':
		case 'string':
		case 'struct':
		case 'list':
		case 'byte_array':
		case 'int_array':
		case 'long_array':
		case 'byte':
		case 'short':
		case 'int':
		case 'long':
		case 'float':
		case 'double':
			return typeDef.kind
		case 'tuple':
			return 'list'
		case 'literal':
			return typeDef.value.kind
		case 'enum':
			return typeDef.enumKind ?? 'string'
		case 'concrete':
		case 'template':
		case 'mapped':
			return getValueKind(typeDef.child, ctx, key, depth + 1)
		case 'reference': {
			const def = typeDef.path
				? ctx.symbols.query(ctx.doc, 'mcdoc', typeDef.path).getData(TypeDefSymbolData.is)
					?.typeDef
				: undefined
			return def ? getValueKind(def, ctx, key, depth + 1) : undefined
		}
		case 'dispatcher': {
			const members = ctx.symbols.query(ctx.doc, 'mcdoc/dispatcher', typeDef.registry).symbol
				?.members
			const ids = members && dispatcherIds(typeDef.parallelIndices, key)
			const types = ids?.flatMap(id => {
				const data = (members![id] ?? members!['%unknown'])?.data
				return TypeDefSymbolData.is(data) ? [data.typeDef] : []
			})
			return types?.length ? common(types) : undefined
		}
		case 'union':
			return common(typeDef.members)
		default:
			return undefined
	}
}

/**
 * The dispatcher members `indices` pick, as mcdoc stores them (no `minecraft:`).
 * Only static indices and `[[%key]]` are known before the value exists.
 */
function dispatcherIds(
	indices: core.DeepReadonly<ParallelIndices>,
	key: string,
): string[] | undefined {
	const ids: string[] = []
	for (const index of indices) {
		let id: string
		if (index.kind === 'static') {
			id = index.value
		} else if (
			index.accessor.length === 1 && typeof index.accessor[0] !== 'string'
			&& index.accessor[0].keyword === 'key'
		) {
			id = key
		} else {
			return undefined
		}
		if (id.startsWith('%')) {
			return undefined
		}
		ids.push(id.replace(/^minecraft:/, ''))
	}
	return ids
}

export type SimpleCompletionValue = {
	value: string
	detail?: string
	documentation?: string
	labelSuffix?: string
	kind?: McdocType['kind']
	completionKind?: core.CompletionKind
	insertText?: string
	sortText?: string
}

// TODO: only accept SimplifiedMcdocType here
export function getValues(
	typeDef: core.DeepReadonly<McdocType>,
	ctx: McdocCompleterContext,
): SimpleCompletionValue[] {
	if (
		typeDef.kind === 'string'
		|| (typeDef.kind === 'literal' && typeDef.value.kind === 'string')
		|| (typeDef.kind === 'enum' && typeDef.enumKind === 'string')
	) {
		const ans = getStringCompletions(typeDef as any, ctx)
		if (ans.length > 0) {
			return ans
		}
	}
	switch (typeDef.kind) {
		case 'union':
			const allValues = new Map<string, SimpleCompletionValue>()
			for (const member of typeDef.members) {
				for (const value of getValues(member, ctx)) {
					allValues.set(value.value, value)
				}
			}
			return [...allValues.values()]
		case 'reference':
			// TODO: de-duplicate this logic from the runtime simplifier
			if (!typeDef.path) {
				return []
			}
			const symbol = ctx.symbols.query(ctx.doc, 'mcdoc', typeDef.path)
			const def = symbol.getData(TypeDefSymbolData.is)?.typeDef
			if (!def) {
				return []
			}
			if (typeDef.attributes?.length) {
				return getValues({
					...def,
					attributes: [...typeDef.attributes, ...def.attributes ?? []],
				}, ctx)
			}
			return getValues(def, ctx)
		case 'literal':
			return [{ value: `${typeDef.value.value}`, kind: typeDef.value.kind }]
		case 'boolean':
			return ['false', 'true'].map(v => ({ value: v, kind: 'boolean' }))
		case 'enum':
			const filteredValues = typeDef.values.filter(value =>
				shouldKeepAccordingToAttributeFilters(value.attributes, ctx)
			)
			return filteredValues.map(v => ({
				value: `${v.value}`,
				detail: v.identifier,
				kind: typeDef.enumKind ?? 'string',
				documentation: v.desc,
			}))
		case 'byte':
		case 'short':
		case 'int':
		case 'long':
		case 'float':
		case 'double':
			return getNumericCompletions(typeDef, ctx)
		default:
			return []
	}
}

function getStringCompletions(
	typeDef: core.DeepReadonly<StringType | EnumType | LiteralType>,
	ctx: McdocCompleterContext,
) {
	const ans: SimpleCompletionValue[] = []
	handleAttributes(typeDef.attributes, ctx, (handler, config) => {
		const mock = handler.stringMocker?.(config, typeDef, ctx)
		if (!mock) {
			return
		}
		const items = ctx.meta.getCompleter(mock.type)(mock, ctx)
		ans.push(
			...items.map<SimpleCompletionValue>(item => ({
				value: item.label,
				kind: 'string',
				labelSuffix: item.labelSuffix,
				detail: item.detail,
				completionKind: item.kind,
				insertText: item.insertText,
				sortText: item.sortText,
			})),
		)
	})
	if (ans.length === 0 && typeDef.kind === 'literal') {
		ans.push({ value: `${typeDef.value.value}`, kind: 'string' })
	}
	return ans
}

function getNumericCompletions(
	typeDef: core.DeepReadonly<NumericType | LongType>,
	ctx: McdocCompleterContext,
) {
	const ans: SimpleCompletionValue[] = []
	handleAttributes(typeDef.attributes, ctx, (handler, config) => {
		const items = handler.numericCompleter?.(config, ctx)
		if (!items) {
			return
		}
		ans.push(...items.map(item => ({
			value: item.label,
			kind: typeDef.kind,
			labelSuffix: item.labelSuffix,
			detail: item.detail,
			completionKind: item.kind,
			insertText: item.insertText,
			sortText: item.sortText,
		})))
	})
	return ans
}
