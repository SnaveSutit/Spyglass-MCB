import { argument as vanillaArgument } from './argument.js'
import { withUtility } from './utility.js'

export * from './argument.js'

/** The vanilla argument parsers plus Utility's. */
export const argument = withUtility(vanillaArgument)
