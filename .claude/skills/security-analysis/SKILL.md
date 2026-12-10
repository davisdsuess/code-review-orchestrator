---
name: security-analysis
description: Security review checklist (OWASP-oriented) for JavaScript/TypeScript backend and frontend code. Use for every changed source file during code review.
---

# Security Analysis

Look for vulnerabilities that the changed code introduces or touches. Report each with the exact
line, a realistic attack or failure, and a fix. Do not report theoretical issues the code cannot
reach.

## Severity guide
- **critical**: remote code execution, auth bypass, SQL/NoSQL injection, hardcoded production secret,
  payment or entitlement bypass.
- **high**: stored/reflected XSS, IDOR (acting on another user's data), missing authorization check
  on a sensitive operation, sensitive data in logs, unvalidated redirect.
- **medium**: missing input validation, weak randomness for tokens, ReDoS-prone regex, verbose error
  messages leaking internals, missing rate limiting on a costly operation.
- **low**: defense-in-depth gaps, missing security headers in examples.

## Checklist (OWASP Top 10 mapped to code)
1. **Injection**: string-built SQL (`` `SELECT … ${id}` ``), `eval`, `new Function`,
   `child_process.exec` with user input, unescaped regex from user input.
2. **Broken access control**: functions that change or read a user's data without checking the
   caller owns it; client-supplied flags trusted for privileges (`isPremium: true` from request).
3. **Cryptographic failures**: secrets or API keys in code, `Math.random()` for tokens/IDs,
   home-made hashing, plaintext passwords or card data.
4. **Insecure design**: business rules enforced only on the client; prices or discounts computed
   from client input; trial/subscription state that can be reset by the user.
5. **Security misconfiguration**: debug flags, permissive CORS (`*` with credentials).
6. **Vulnerable components**: outdated or unpinned dependencies added in the PR.
7. **Identification/auth failures**: missing expiry checks on sessions or subscriptions, comparing
   secrets with `==` instead of a constant-time compare.
8. **Data integrity**: deserializing untrusted data without validation.
9. **Logging failures**: logging tokens, payment data or personal data.
10. **SSRF**: fetching URLs taken from user input.

```ts
// Bad: entitlement trusted from the caller
function upgrade(user: User, req: { plan: string; paid: boolean }) { if (req.paid) user.plan = req.plan; }
// Good: entitlement comes from a verified payment record
function upgrade(user: User, payment: VerifiedPayment) { user.plan = payment.plan; }
```

## Output
For each issue: line, severity (above), category `security`, a one-sentence attack scenario, and
the fix. If nothing applies, say so explicitly instead of inventing an issue.
