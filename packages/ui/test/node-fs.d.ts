/**
 * The two `node:fs` functions the stylesheet test uses. `ui` is a browser package, so it does not
 * load the Node type definitions (they would put `Buffer` and friends in scope for `src`); the
 * tests declare the little they need.
 */
declare module 'node:fs' {
  export function readFileSync(path: URL, encoding: 'utf8'): string;
  export function readdirSync(path: URL): string[];
}
