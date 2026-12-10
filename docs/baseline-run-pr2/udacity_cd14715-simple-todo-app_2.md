# 🔍 Code Review Report

## Summary

| Metric | Value |
|--------|-------|
| **Overall Score** | 17/100 |
| **Files Reviewed** | 1 |
| **Critical Issues** | 3 |
| **High Priority Tests** | 7 |
| **Refactoring Opportunities** | 5 |

## 🎯 Top Recommendations

1. 🚨 **security**: Replace all three SQL injection vulnerabilities before merging. `searchTodos` (line 120), `searchTodosByStatus` (line 128), and `getTodosByUser` (line 136) each embed user-supplied input directly into raw SQL strings via template literals or string concatenation. Switch all three to parameterized queries using the `$1`/`$2` placeholder style already established by the rest of the file.
   - Files: src/todo.ts

2. 🚨 **testing**: Add tests for all three new functions covering both happy paths and injection payloads. The test file currently provides 0% coverage of `searchTodos`, `searchTodosByStatus`, and `getTodosByUser`. At minimum, assert that the constructed SQL never embeds the raw input string, and verify that parameterized bind variables are used correctly.
   - Files: src/todo.test.ts, src/todo.ts

3. ⚠️ **bug-risk**: Fix the wrong parameter type on `searchTodosByStatus`. The parameter is typed as `string` but the `Todo` interface and all other functions use `completed: boolean`. Passing the string `'false'` is truthy in JavaScript, meaning the function will silently return the wrong rows — the fix is to change the signature to `searchTodosByStatus(completed: boolean)`.
   - Files: src/todo.ts

4. ⚠️ **security**: Add authorization checks to `getTodosByUser`. The function accepts any `userId` without verifying that the requesting caller owns that user ID, creating an Insecure Direct Object Reference (IDOR) vulnerability. Pass the authenticated caller's identity into the function and reject mismatches.
   - Files: src/todo.ts

5. ⚠️ **testing**: Extend test coverage to the existing untested functions: `createTodo`, `getAllTodos`, `getTodoById`, `updateTodoStatus`, and `deleteTodo`. These are all completely uncovered despite `createTodo` being imported in the test file. Mocking `db.query` per test is the recommended approach.
   - Files: src/todo.test.ts, src/todo.ts

## 📁 File Details

### 📄 `src/todo.ts`

**Quality Score:** 16/100 | **Coverage:** ~18%

#### Issues (7)
  - Line 120: `critical` SQL injection in searchTodos: the `keyword` parameter is interpolated directly into the SQL string via a template literal. An attacker can supply a value like `%' OR '1'='1` to dump the entire table, or use `'; DROP TABLE todos; --` to destroy data. The rest of the codebase consistently uses parameterized queries ($1, $2…) but this function abandons that pattern entirely.
  - Line 128: `critical` SQL injection in searchTodosByStatus: the `completed` parameter (typed as `string`, not `boolean`) is concatenated directly into the SQL string with the `+` operator. An attacker can supply `true OR 1=1` or a UNION SELECT payload to exfiltrate arbitrary data. The parameter should be a boolean typed at compile time and passed as a bind variable.
  - Line 136: `critical` SQL injection in getTodosByUser: `userId` is interpolated directly into the template literal inside single-quoted SQL string delimiters. An attacker can close the quote early, e.g. `' OR '1'='1`, or inject a UNION SELECT to read any row in the database. Because this function also performs a JOIN, the blast radius includes both `todos` and `user_todos` tables.

  *...and 4 more*

#### Test Gaps (10)
  - `searchTodos (line 113)` (critical priority)
  - `searchTodosByStatus (line 125)` (critical priority)

  *...and 8 more*

#### Refactoring Opportunities (5)
  - **pattern-improvement**: All three new functions build SQL strings through direct interpolation or concatenation instead of using parameterized queries, which is the established pattern in every other function in the file. Replace each interpolated query with a parameterized equivalent to match the existing convention.
  - **rename**: The parameter `completed` is typed as `string` in the new function but the `Todo` interface declares `completed: boolean`. Rename the parameter type to `boolean` and rename the function to `getTodosByStatus` to match the naming pattern of `getTodoById` and `getTodosByUser`, distinguishing a filter-fetch from a text search.

  *...and 3 more*

---

*Generated at 2026-12-10T09:30:26.681Z • Duration: 213374ms*
