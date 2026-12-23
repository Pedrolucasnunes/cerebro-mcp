# ADR 014: The TypeScript scripts run on Node 24 as they are, by type stripping

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-22 |

## Context

ADR 008 put the scripts in Node, as plain `.mjs`, and left to PR 5 how `scripts/eval.ts` and `scripts/measure.ts` run. They're bigger than `setup.mjs` and `reindex.mjs`: they parse the golden set, score cases, keep percentiles, and clean up what they write. Types would catch mistakes there, and their logic needs tests.

Node runs TypeScript files itself. Its docs ("Modules: TypeScript", v24) say:
- History: v23.6.0, "Type stripping is enabled by default"; v24.3.0, "Type stripping no longer emits an experimental warning"; v24.12.0, "Type stripping is now stable".
- "Node.js will replace TypeScript syntax with whitespace, and no type checking is performed."
- "Node.js ignores `tsconfig.json` files".
- "file extensions are mandatory in `import` statements and `import()` expressions: `import './file.ts'`, not `import './file'`."
- "the `type` keyword is necessary to correctly strip type imports. Without the `type` keyword, Node.js will treat the import as a value import, which will result in a runtime error."
- Syntax that turns into JavaScript, such as enums, `namespace` with runtime code, parameter properties and import aliases, "will error".

`package.json` already requires Node 24 (`engines`), and CI runs Node 24. Here, Node 24.14.1 ran a `.ts` file with no warning, and an `enum` failed with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`.

## Decision

- The new scripts are `.ts` files, run with `node scripts/<name>.ts`: no runner, no build.
- They use only syntax Node can strip: no enums, no namespaces with code, no parameter properties, no import aliases. Relative imports end in `.ts`, and type-only imports carry the `type` keyword (`import type`, or `type` before a name).
- `tsc` checks their types, since Node doesn't. `scripts/tsconfig.json` has the options Node's docs recommend (`noEmit`, `target: esnext`, `module: nodenext`, `rewriteRelativeImportExtensions`, `erasableSyntaxOnly`, `verbatimModuleSyntax`), plus `strict` and Node's types. `npm run typecheck` checks it, so CI does too. With `erasableSyntaxOnly`, an enum fails the typecheck (`TS1294`) before it can fail at run time.
- `@types/node` 24 is a dev dependency, for Node's APIs in the scripts.
- The scripts' logic lives in `scripts/lib/`, with no `node:` imports, so the tests run it in workerd with the rest. The tests import it with the `.ts` extension, which `test/tsconfig.json` allows (`allowImportingTsExtensions`). The command-line files, `scripts/eval.ts` and `scripts/measure.ts`, keep only what needs Node: the environment, files, Ctrl+C and the terminal. `scripts/lib/cli.ts` is the one file in `lib` that needs Node too, the terminal code the two share, and it has no tests.
- `setup.mjs` and `reindex.mjs` stay as they are. Moving them is outside PR 5.

## Alternatives considered

- **`tsx` or another runner:** runs any TypeScript, but it's another dependency, and it doesn't check types either.
- **Compiling with `tsc`:** a build step before every run, and its output to keep out of Git.
- **JSDoc types in `.mjs`, checked by `tsc`:** no new way to run anything, but types in comments are harder to read and write.
- **Plain `.mjs`, as in ADR 008:** nothing checks the types, and the eval's scoring is the kind of code where a wrong type hides a wrong number.

## Consequences

- One way to run every script, `node scripts/<name>`, whether it ends in `.mjs` or `.ts`.
- A type error doesn't stop a script from running: only `npm run typecheck` shows it.
- Node 24 or later is required, as `package.json` already says.
- Line numbers in errors are the file's own: "Since inline types are replaced by whitespace, source maps are unnecessary for correct line numbers in stack traces".
- `scripts/lib/origin.ts` repeats `reindex.mjs`'s rule for the Worker's address, since importing `reindex.mjs` would run it.

## Revisit when

A script needs syntax Node can't strip, or path aliases from `tsconfig.json`; or `setup.mjs` and `reindex.mjs` grow enough to want types.
