import type { MetaRegistry } from '@spyglassmc/core'
import { getMockNodes as vanillaGetMockNodes, register as registerVanilla } from './argument.js'
import { register as registerUtility, withUtilityMockNodes } from './utility.js'

export * from './argument.js'

/** The vanilla completions plus Utility's. */
export const getMockNodes = withUtilityMockNodes(vanillaGetMockNodes)

export function register(meta: MetaRegistry) {
	registerVanilla(meta)
	registerUtility(meta)
}
