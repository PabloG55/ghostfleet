// lib/secret-scrub.mjs — ONE function for "what may be kept of text a person pasted".
//
// scrubSecrets and scrubDeep, and every shape they apply, are in lib/secret-shape.mjs, which the
// mod's ledger scrubs with too; this re-exports them under the name the rest of lib/ knows.
export { scrubSecrets, scrubDeep } from './secret-shape.mjs';
