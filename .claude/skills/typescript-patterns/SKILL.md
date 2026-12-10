---
name: typescript-patterns
description: Reviews TypeScript code for type safety, idiomatic patterns and common type-system pitfalls. Use for .ts/.tsx files during code review.
---

# TypeScript Patterns Reviewer

Checklist for reviewing TypeScript in a pull request. Report only what you can point to in the
code, with the line number.

## Type safety (category `bug-risk` or `best-practice`)
| Smell | Why it matters | Severity |
|---|---|---|
| `any` in public signatures or data models | turns off checking for every caller | medium (high if on money/auth data) |
| `as` casts that widen or bypass checks (`as unknown as T`, `as any`) | hides a real type mismatch | medium |
| Non-null assertion (postfix exclamation operator) on values that can be missing (`find()`, `Map.get`, optional props) | runtime `undefined` crash | high if on a likely-missing value, else low |
| `@ts-ignore` / `@ts-expect-error` without a reason | silences future errors too | low |
| Untyped `JSON.parse` result used as a domain type | no runtime validation of input | medium (high for external input) |
| Missing return types on exported functions | API drifts silently | low |

```ts
// Bad: the cast lies, nothing checks the shape
const user = JSON.parse(body) as User;
// Good: validate at the boundary
const user = UserSchema.parse(JSON.parse(body));
```

## Idiomatic patterns (category `best-practice` / `maintainability`)
- Model state with **discriminated unions** instead of several optional booleans
  (`{ status: 'active'; renewsAt: Date } | { status: 'cancelled' }`).
- Use `readonly` / `as const` for data that must not change; prefer `ReadonlyArray` in parameters.
- `enum` vs union of string literals: prefer literal unions unless the enum is used at runtime.
- Exhaustive `switch` on unions with a `never` check in `default`.
- Use `unknown` instead of `any` for caught errors and external data; narrow before use.
- Prefer `Map`/`Set` over objects used as dictionaries when keys are dynamic.
- Dates: store as `Date` or ISO strings consistently; never compare dates as locale strings.

## Async and errors
- Every `Promise` is awaited or explicitly handled; no floating promises in loops (`forEach(async …)`).
- `try/catch` around `await` that can reject; do not swallow errors with an empty `catch`.
- Do not mix sync throws and rejected promises in one API.

## Money and numbers
- Floating point for currency (`price * 0.9`) is a **bug-risk**: rounding errors. Use integer
  cents or a decimal library. Severity high when the value is billed.
- Magic numbers (prices, limits, durations) belong in named constants.

## Output
For each finding give: the line number, a severity (`critical`/`high`/`medium`/`low`/`info`),
a category from the CodeQualityResult enum, what is wrong, why it matters, and a concrete fix.
Do not report style nits a formatter would fix.
