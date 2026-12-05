/**
 * Cordis plugin no-op entry when loaded as a DSH profile bundle.
 * All composition rules are supplied declaratively via ./cordis.patch.yml.
 */
export const name = 'dsh-computer-use-kit'
export function apply() {}
export * from './paths.mjs'
export * from './patcher.mjs'
