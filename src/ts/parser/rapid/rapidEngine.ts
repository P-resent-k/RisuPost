// One optional entry point keeps the SDK and its host in the same JS realm.
// These imports resolve to asset URLs. Only the selected WASM is fetched.
export * as sdk from '@panpka/rapidcbs'
export { default as v1 } from '@panpka/rapidcbs/rcbs.wasm?url'
export { default as v2 } from './rcbs2.wasm?url'
export { createRuntime, observingHost } from './compiled'
