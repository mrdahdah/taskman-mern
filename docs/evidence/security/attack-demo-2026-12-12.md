# Attack demo 2026-12-12

- Target: https://taskman-mauve.vercel.app
- Date: 2026-12-12
- Commit: e1aed21
- Command: `node scripts/quality/attack-demo.mjs --base https://taskman-mauve.vercel.app`
- Exit code: 0

```text
Attack demo against https://taskman-mauve.vercel.app

A1 No token on a protected route
  request : GET /api/workspaces
  expected: 401
  actual  : 401
  result  : PASS

A2 Forged JWT (alg none)
  request : GET /api/workspaces + Bearer alg=none
  expected: 401 or 403
  actual  : 403
  result  : PASS

A3 JWT signed with a wrong secret
  request : GET /api/workspaces + Bearer HS256 (wrong key)
  expected: 401
  actual  : 401
  result  : PASS

A4 NoSQL operator injection on login
  request : POST /api/auth/login {"email":{"$ne":null},"password":{"$ne":null}}
  expected: 400 or 401 (never 200)
  actual  : 401
  result  : PASS

A5 Login brute force (throwaway account)
  request : POST /api/auth/login x up to 15 wrong passwords
  expected: 429 by attempt 5 or 6 (lockout: 5 failures / 15 min, also unknown emails)
  actual  : 429 at attempt 5
  result  : PASS

A6 Oversized JSON body (~2 MB)
  request : POST /api/auth/login 2 MB body
  expected: 413 (or 400)
  actual  : 413
  result  : PASS

A7 CORS from a hostile origin
  request : GET /api/health and OPTIONS /api/workspaces with Origin: https://evil.example
  expected: no Access-Control-Allow-Origin
  actual  : GET: absent; preflight: absent
  result  : PASS

A8 Secret file probing
  request : GET /.env, GET /.git/config
  expected: 404, no content leak
  actual  : /.env -> 404; /.git/config -> 404
  result  : PASS

A9 XSS probe in path
  request : GET /api/workspaces/<script>alert(1)</script>/tasks
  expected: 401/404, payload not reflected
  actual  : 401, not reflected
  result  : PASS

A10 Mass assignment on signup
  request : POST /api/auth/signup with role=admin,isAdmin=true,emailVerified=true
  expected: no privileged flag set in response
  actual  : 201, no privileged flag
  result  : PASS

10/10 attacks blocked
```
