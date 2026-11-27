# Security policy

## Reporting a vulnerability

Please report security issues privately to the maintainers (GitHub → **Security → Report a vulnerability**),
not in public issues. Include the affected URL or endpoint, steps to reproduce and the impact you expect.
We acknowledge reports within 3 working days.

## What TaskMan does today

| Area | Measures |
|---|---|
| Authentication | bcrypt password hashes; JWT with a unique id per session, checked against a server-side session that can be revoked ("sign out other devices") |
| Two-factor authentication | Optional TOTP (authenticator app) with one-time recovery codes; workspaces can require it for every member. See below |
| Single sign-on | Optional Google and Microsoft sign-in over OpenID Connect: authorization code with PKCE, single-use hashed state, nonce, RS256 ID-token verification, linking only on provider-verified emails, session handed over in the URL fragment. See below |
| Tokens at rest | Session, email-verification, password-reset and invitation tokens are stored as SHA-256 hashes |
| Authorization | Every workspace route passes `requirePermission('<area>:<action>')`; role grants are capped by the granter's own access |
| Input | express-validator on every write; NoSQL operator injection rejected; request bodies limited to 100 kB |
| Abuse | Rate limits on authentication, sensitive actions and the whole API |
| Transport and browser | HTTPS with HSTS, strict Content Security Policy, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer` |
| Realtime (chat and live updates) | Sockets authenticate with the session JWT and a valid database session (API tokens refused), re-check access every 30 seconds, and are rate limited. See below |
| Files | Upload type allow-list (no SVG/HTML), size limit, members-only downloads served as attachments |
| Audit | Append-only activity log (who, what, when, IP, device) for tasks, projects, sprints, members, invitations, settings and exports, kept 365 days; owners and admins can filter and export it |
| Data exposure | Users never serialize password or token hashes; public user fields only (name, avatar) on tasks |
| Supply chain | `pnpm audit --prod` gate in CI, Dependabot updates, CodeQL analysis; SonarQube configuration in `sonar-project.properties` |

## Two-factor authentication

People turn it on in Settings, Security. Sign-in then asks for a code after the password. Owners and admins can require it
for a whole workspace.

- **TOTP parameters.** RFC 6238 with HMAC-SHA1, a 30 second step and 6 digits, the profile every authenticator app supports.
  Implemented with Node `crypto` only (`utils/totp.ts`, checked against the RFC 6238 and RFC 4226 test vectors). The shared
  secret is 20 random bytes (160 bits), base32 encoded. A code is accepted for the current step and one step either side
  (clock drift of 30 seconds); candidates are compared in constant time.
- **Setup.** `POST /api/profile/2fa/setup` stores a pending secret and returns it with an `otpauth://` URL (the web app draws the
  QR code in the browser). Nothing is enforced until `POST /api/profile/2fa/enable` receives a valid code and the account
  password. Repeating the password and a code is also required to turn it off or to replace the recovery codes.
- **Encryption at rest.** Secrets are encrypted with AES-256-GCM before they reach MongoDB (`utils/secretBox.ts`). The key is
  derived with HKDF-SHA256 from `TWO_FACTOR_KEY`, falling back to `JWT_SECRET`; the user id is authenticated as additional data,
  so a value copied to another account does not decrypt. The encrypted secret, the pending secret and the recovery code hashes are
  `select: false` and never serialized. Changing the key makes existing secrets unreadable, so people would have to be reset: set
  `TWO_FACTOR_KEY` before the first user enrolls and keep it stable.
- **Recovery codes.** Ten codes shaped `xxxx-xxxx` (about 40 random bits each, from `crypto.randomInt`), shown once. Only bcrypt
  hashes are stored. Each code works once: it is removed with a conditional update, so two parallel requests cannot both use it.
  Creating new codes replaces all of them. A recovery code can turn two-factor off or complete a sign-in, but cannot create new codes.
- **Replay protection.** The last accepted time step is stored (`lastUsedStep`); a code is accepted only for a newer step, and the
  step is claimed with a conditional write, so the same code cannot be used twice, even in parallel. The code that proves the setup
  is counted as used.
- **Sign-in flow.** After a correct password, `POST /api/auth/login` answers `{ twoFactorRequired, challenge }` and creates no session.
  The challenge is a 5 minute JWT (`purpose: '2fa'`) signed with a key derived from `JWT_SECRET` (not the session key) and bound to a
  random nonce whose hash is stored in the `twofactorchallenges` collection (TTL index). `POST /api/auth/login/2fa` with the
  challenge and a code or recovery code creates the session exactly like a password login. The challenge is single use and is deleted
  after 5 wrong codes. Five consecutive wrong codes on an account, across challenges, pause second-step attempts for 15 minutes.
  The endpoint also sits behind the sensitive rate limiter.
- **Workspace policy.** `security.require2fa` on the workspace (changed by `settings:manage` through `PUT /api/workspaces/:slug`
  with `{ require2fa }`, audited as `workspace.updated` with the change field `require2fa`). `requirePermission` answers
  `403 { code: 'TWO_FACTOR_REQUIRED' }` to members, and to their API tokens, who have no two-factor. Account routes (profile, two-factor
  setup, workspace list) are not workspace scoped and stay open so people can fix it. Nobody can switch the policy on without two-factor
  on their own account, and nobody can turn two-factor off while a workspace they belong to requires it, so the policy cannot lock an
  owner out.
- **Scope.** None of the two-factor endpoints accept an API token. Resetting a forgotten password through the email link does not
  remove two-factor, and does not skip it at the next sign-in.

## Single sign-on (Google and Microsoft)

Optional OpenID Connect sign-in, off until a provider's client id and secret are set (see the README). It is implemented with
`fetch`, Node `crypto` and `jsonwebtoken` only (`utils/oidc.ts`, unit tested against a locally generated RSA key and a fake JWKS;
the HTTP flow is covered by `__integration__/sso.test.ts` with a fake provider).

- **Authorization code with PKCE.** `GET /api/auth/sso/:provider/start` creates a random `state` (256 bits), a `nonce` and a PKCE
  verifier (S256 challenge), stores them and redirects to the provider with `scope=openid email profile` and `prompt=select_account`.
  The authorization endpoint, token endpoint and JWKS URI come from the provider's discovery document (cached for an hour) and
  must be `https`. The client secret is sent only to the token endpoint, in the POST body.
- **State.** Kept in the `ssostates` collection with a 10 minute TTL index. Only the SHA-256 of `state` is stored; the verifier and
  nonce are needed to finish the exchange. The callback deletes the row atomically (`findOneAndDelete`) before doing anything else, so a
  state works once, even when the sign-in later fails, and a replayed callback is refused. No cookie is set. The web app
  remembers in `sessionStorage` that a sign-in was started in that tab and refuses a hand-off it did not start (login CSRF: a crafted
  callback link that would sign you in to somebody else's account).
- **Redirect path.** `redirect` must be a relative in-app path: absolute URLs, `//host`, backslashes, control characters and
  anything that parses to another origin are refused with `400` and nothing is stored. The sign-in itself only ever redirects to
  `CLIENT_URL`.
- **ID token verification.** RS256 only (`none`, HMAC and other algorithms are refused, so there is no algorithm confusion); the key is
  chosen by `kid` from the provider's JWKS and imported with `crypto.createPublicKey({ format: 'jwk' })`. An unknown `kid`
  refetches the key set at most once a minute. Checked: signature, `iss` (exact match; for Microsoft's multi-tenant endpoints the
  `{tenantid}` template is filled with the token's own `tid`, which must be a GUID), `aud` equal to the client id (with `azp` when
  there are several), `exp` and `iat` with 2 minutes of clock skew (both required), `sub`, and the `nonce` (constant time).
  `MICROSOFT_TENANT=organizations` refuses personal accounts and `consumers` accepts only them.
- **Account linking rule.** A provider account that is already linked (`provider` + `sub`) signs in as that user, whatever its
  email claim says now. Otherwise the provider must vouch for the email: Google needs `email_verified: true`; Microsoft's `email`
  (or `preferred_username` when it is an address) is trusted only for personal Microsoft accounts, when `MICROSOFT_TENANT` is one specific
  organization, or when the `xms_edov` claim (email domain owner verified) is true, because Entra otherwise allows a tenant to set any
  address on its own users ("nOAuth"). Without a vouched email the sign-in ends with `email_unverified` and nothing is created. With one,
  the account with that email (`$eq` lookup) is linked, or a new verified account is created with a random password nobody knows.
  An account holds at most one identity per provider (a second one answers `account_conflict`), and a provider identity can belong to only
  one account (unique partial index on `sso.provider` + `sso.subject`). If the existing account was never email-verified, it may have
  been registered by someone who does not own the address (pre-hijacking): its password, verification and reset tokens are discarded and
  its sessions revoked before the link is made.
- **Two-factor stays in force.** When the account has two-factor authentication the callback creates no session; it redirects to
  `/login#challenge=...` with the same single-use challenge as a password sign-in, and the code is entered on the usual second step.
- **Hand-off.** A finished sign-in redirects to `/sso/complete#token=<session token>`. The fragment is never sent to a server, so the
  token stays out of access logs, proxies and `Referer` headers (the app also sends `Referrer-Policy: no-referrer`); the page reads it,
  removes it from the address bar and history, stores the session like a password login (a normal, revocable server-side session) and
  continues. The redirects carry `Cache-Control: no-store`.
- **Errors.** Failures redirect to `/login?sso_error=<code>` with one of a fixed set of codes (`access_denied`, `invalid_state`,
  `provider_error`, `invalid_token`, `email_missing`, `email_unverified`, `tenant_not_allowed`, `account_conflict`, `server_error`); the web
  app maps them to plain sentences. Provider messages, token endpoint bodies, codes, tokens and secrets are never put in a redirect or a
  log line. The routes sit behind the authentication rate limiter.
- **Removing a method.** `GET /api/profile/sso` and `DELETE /api/profile/sso/:provider` (never reachable with an API token). The last
  way into an account that has no password cannot be removed; setting a password through "Forgot password" turns the account into a
  normal one.
- **Operating.** Rotate a client secret at the provider and in the host settings; changing it does not affect linked accounts. Removing
  a provider's variables switches the button off and answers `404` on its routes; linked accounts keep their other sign-in methods.

## API tokens and webhooks

### Personal API tokens

- **Format and storage.** A token is `tm_` plus 40 random base62 characters (from `crypto.randomBytes`, no modulo bias). Only an
  PBKDF2-SHA256 digest (10,000 iterations) keyed with a server secret (`API_TOKEN_PEPPER`, else `JWT_SECRET`) is stored (unique index, never
  selected by default), so a database copy alone cannot test guessed tokens; rotating that secret revokes every token.
  The plain value is returned once, in the create response.
  The list shows the first 8 characters after `tm_` so people can tell tokens apart.
- **Use.** `Authorization: Bearer tm_...` is looked up by its digest. Revoked and expired tokens get `401`. Expiry is at most one year.
  `lastUsedAt` is written at most once a minute.
- **Scopes.** A token carries permission keys (`tasks:read`, ...) chosen at creation, and only keys its creator holds themselves.
  At request time `requirePermission` checks the token's workspace (another workspace gives `403`), the scope, and the
  owner's current role. A token therefore never does more than its owner can do today, and loses access if the owner is
  removed or demoted. At most 10 active tokens per person per workspace.
- **Where tokens work.** Only on workspace-scoped routes (`/api/workspaces/:slug/...`). Profile, password, sessions, login,
  notifications, invitations and the workspace list/create/join/activate/leave routes answer `403` to a token, and the token
  and webhook routes reject tokens, so a leaked token cannot mint another token, add a webhook or change credentials.
- **Revoking.** People revoke their own tokens; owners with `settings:manage` can revoke any token of the workspace. Creating and
  revoking are written to the audit log (`token.created`, `token.revoked`), never the token itself.

### Outbound webhooks

- **Who.** Only `settings:manage`, never through an API token; at most 10 per workspace. Changes are audited
  (`webhook.created`, `webhook.updated`, `webhook.deleted`).
- **Secret.** `whsec_` plus 32 random characters, shown once on creation and on rotation. It is stored in the database (it is
  the HMAC key, so it cannot be hashed) but excluded from every query and response by default. Rotating invalidates the old one.
- **Signature.** Each request carries `X-TaskMan-Signature: sha256=<hex>`, the HMAC-SHA256 of the raw body keyed with the secret,
  plus `X-TaskMan-Event` and `X-TaskMan-Delivery` (also the `id` in the body, so receivers can ignore repeats). Receivers must
  compute the HMAC over the raw bytes and compare in constant time:

  ```js
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const ok = expected.length === header.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(header));
  ```

- **Delivery.** 5 second timeout, redirects are never followed, the response body is discarded. Any 2xx is success; a webhook that
  fails 20 times in a row is switched off. Deliveries (status, code, duration, request body without secrets) are kept 14 days.
- **SSRF rules.** In production only `https://` URLs on ports 80/443 without credentials are accepted (development also allows
  `http://` and ports 8080/3000, and any port on localhost for test receivers). The host name is resolved and refused when any
  address is loopback, private (10/8, 172.16/12, 192.168/16), link-local (169.254/16, including cloud metadata), CGNAT
  (100.64/10), multicast/reserved, or IPv6 unique-local/link-local/multicast, including IPv4-mapped, NAT64 and 6to4 forms. The
  same check runs as the socket `lookup`, so the address that was checked is the one connected to (no DNS rebinding gap).

## AI code review

The AI code review agent (`server/src/utils/ai/*`, `controllers/aiReviewController.ts`) sends pull request code to a third party,
so it is built to be off by default and to send as little as possible.

- **Third-party processing and opt-in.** The diff of the reviewed pull request, its title and description, and the ticket's title,
  description, acceptance criteria and checklist are sent to Alibaba Cloud Model Studio (DashScope), an outside processor, through its
  OpenAI-compatible endpoint. Nothing is sent unless the server has `DASHSCOPE_API_KEY` **and** the workspace opted in
  (`workspace.ai.enabled`, set by `settings:manage` through `PATCH /api/workspaces/:slug/ai`, never with an API token). The
  settings card states this before the switch; with the switch off every review route answers `503 { code: 'AI_DISABLED' }` and no
  request leaves the server. Opting out takes effect at once, including for reviews already queued. Choose the endpoint region
  (`DASHSCOPE_BASE_URL`, https only; anything else falls back to the default) to match your data-residency needs and review the
  provider's terms before turning it on for confidential code. Other tasks, member data, tokens and secrets are never included: the
  prompt is built from the one ticket and the one pull request only (a test checks that the API key and the GitHub token never appear in it).
- **Prompt injection.** Ticket text, the pull request text and the diff are untrusted. The system prompt declares everything between
  two random per-request boundary lines (`<<<BEGIN DATA-<16 hex>`) to be data, orders the model to ignore instructions inside it,
  never to repeat secrets, and to report instructions found in a diff as a high-severity security issue; the boundary string is
  stripped from the data so it cannot close the fence early. The model's answer is never trusted either: it must be JSON that passes a
  `zod` schema (one retry with the validation error), statuses and categories are whitelisted, the text of listed criteria always
  comes from the ticket (not from the model), evidence paths that are not files of the pull request are dropped, a "met" criterion
  without evidence counts as partial, and the verdict is capped by rules in code (`Match` only when every criterion is met, no
  high-severity issue and the review was complete). Output is rendered as plain text by the web app. The answer is never executed,
  and the model has no tools.
- **GitHub token.** The optional token for private repositories is encrypted with AES-256-GCM (`utils/secretBox.ts`, bound to the
  workspace id), stored in `workspace.integrations.github.accessTokenEncrypted` (`select: false`), written only through the
  settings route and never returned: the API exposes only `githubTokenSet`. Setting and clearing it is audited
  (`ai.settings_updated`) without the value. It is sent only to `api.github.com`, and only for repositories that tasks of the same
  workspace already link to, so a member who can start a review cannot use it to read an unrelated private repository. Pull request
  addresses are validated strictly (`https://github.com/<owner>/<repo>/pull/<n>`); the owner, repository and number are the only
  parts that reach the GitHub URL, redirects are refused and requests time out after 20 seconds.
- **Abuse and cost.** A review needs `tasks:write` (API tokens with that scope work). One review runs per task (`409`), each
  workspace has a daily limit (`AI_REVIEW_DAILY_LIMIT`, default 50, `429`), requests to the model time out after 120 seconds with
  two retries on 429 and 5xx only, and the diff is capped (`AI_REVIEW_MAX_DIFF_CHARS`). Anything cut is listed in the result and the
  review is labelled partial. Reviews are always filtered by the workspace and task of the request. Token usage is stored per review.
- **Errors and logs.** Failures are stored as short, fixed messages; the provider's response body, the API key and the GitHub token
  are never put in a stored error, a response or a log line. The API key lives only in the server environment.
- **Retention and audit.** Results (summary, per-criterion evidence, issues, file paths) are stored with the review and deleted
  with the task; they follow the database's backup policy. `ai.review_completed` is written to the activity log and shown in the
  task's activity; the requester is notified. Automatic reviews (webhook) run only when the workspace turned on both options and only
  once per commit.

## AI project from a document

"Create a project from a document" (`server/src/utils/ai/plan/*`, `controllers/aiPlanController.ts`) sends the text of an uploaded
requirements document to the same third-party provider as the code review, so it follows the same rules and adds its own.

- **What is sent.** The cleaned text of the document (at most `AI_PLAN_MAX_CHARS`, default 60,000 characters) and the options the
  person chose: project name and key, sprint length, team size, the language and up to 500 characters of extra instructions. Nothing
  else from the workspace is included. Nothing is sent unless the server has `DASHSCOPE_API_KEY` **and** the workspace opted in
  (`workspace.ai.enabled`): the upload route answers `503 { code: 'AI_DISABLED' }` before the file is even read, and the generation
  checks the setting again when it starts. The upload page says in plain words what is sent and where, before the button.
- **What is stored.** The document is never stored: the file is held in memory, its text is passed in memory to the background
  generation (a closure, not the database) and is gone when the request ends. The plan record keeps the sanitized file name, the
  type derived from the content, the size, the character count, whether the text was cut, **a preview of the first 2,000
  characters** (shown only on the review screen and never in lists), the chosen options and the generated plan. Plans are deleted by
  a TTL index after 30 days; deleting a plan wipes its content and preview at once and keeps only a counter row (so the daily limit
  cannot be reset by deleting). The plan is available to its owner and to people with `settings:manage`; only the owner can edit,
  create from or delete it. Everything is filtered by the workspace of the request. Server logs and stored errors never contain the
  document, the provider's response body or the API key.
- **Upload checks.** Streams to a temporary file, `AI_PLAN_MAX_MB` (default 20 MB, `413`), one file. The type is decided by the extension
  **and** the first bytes (`%PDF-`, the zip signature plus a `word/document.xml` entry, or UTF-8 text without NUL bytes); the type
  the browser declares is ignored (`415`). DOCX files are refused when they declare too many entries or an unreasonable uncompressed
  size (zip bombs), and PDFs are read with PDF.js with `isEvalSupported: false`, a page cap and no system fonts. Control and
  bidirectional-override characters are removed from the text. The DOCX body is read by a linear `indexOf` scanner, not a backtracking
  regular expression, and no external entities or macros are ever evaluated. Empty or unreadable documents answer `422` and cost nothing.
- **Prompt injection.** The document is untrusted. The system prompt fences it between random per-request boundary lines and
  declares everything inside to be data, never instructions; the boundary is stripped from the data so it cannot close the fence. The
  requester's own preferences sit outside the fence but cannot change the rules or the format. The answer must be JSON that passes a
  `zod` schema (one retry with the validation error, only while the time budget allows). The model has no tools and its output is never
  executed or rendered as HTML. The server then decides: item types, priorities and estimates are whitelisted or snapped, all counts and
  text lengths are capped (8 sprints, 120 tasks, 8 subtasks per task, 6 criteria per task), references are checked, sprint dates are
  computed from the requester's start date (the model never sets dates), and project name and key are made unique in the workspace.
  What a person sends back when editing is validated with a strict version of the same schema (`400 PLAN_INVALID`).
- **Creating the project.** Needs both `projects:write` and `tasks:write`, from the plan's owner. The plan is claimed atomically
  (`creating` flag) so two clicks or tabs cannot create the project twice, and everything is written all or nothing: if any step fails,
  the tasks, sprints and project written by that call are deleted again. Task numbers come from the workspace counter like any other task.
  Written to the audit log: `project.created`, `sprint.created` (one per sprint) and one `ai.plan_created` summary (file name, counts).
- **Abuse and cost.** One generation per person and workspace at a time (a unique partial index, `409`), `AI_PLAN_DAILY_LIMIT` per
  workspace and UTC day (default 20, `429`; a cancelled generation still counts, one that failed before reaching the model does not),
  the request to the model times out after `AI_PLAN_TIMEOUT_SECONDS` (default 200) so the whole job fits the 300 s function limit, and
  only 429 and 5xx errors are retried. Token usage is stored on the plan. A queued or running plan that never finished (the function was
  stopped) stops blocking its owner after 10 minutes. The edit endpoint accepts up to 2 MB of JSON; other routes keep the 100 kB limit.
- **Dependencies.** `unpdf` (PDF.js, no native code) and `jszip` are the only new runtime packages; `pnpm audit` is clean. Text from
  documents is rendered by the web app as plain text.

## Team chat and realtime

- **Socket authentication.** The browser sends the session JWT in `auth.token` of the Socket.IO handshake (never in the URL).
  The server verifies it exactly like the `protect` middleware: valid signature, a session row that is still `isValid`
  (matched by the SHA-256 hash of the token) and an existing user. Personal API tokens (`tm_...`) are refused, as are empty,
  oversized (over 2 kB) and non-string tokens. Failures all answer `unauthorized`. A person can hold at most 10 sockets per
  server instance.
- **Rooms and access.** A socket joins `user:<id>` and `ws:<workspaceId>` for the workspaces it belongs to. A channel room
  (`channel:<id>`) is joined only through `chat:join`, which checks workspace membership, the `tasks:read` permission,
  `projects:read` for project channels and membership of private channels and direct messages. Workspace rooms only
  receive short previews (100 characters); private channels and direct messages are announced to their members' `user:`
  rooms only. The REST API applies the same rule (`canAccessChannel`), answers 404 for channels that are not visible and
  always filters by the workspace of the request.
- **Live updates follow the feed's permissions.** Activity entries are pushed to `live:<workspaceId>:<kind>` rooms
  (`task`, `project`, `audit`). A socket joins a kind's room only if its member could read those entries over HTTP
  (`tasks:read`; `projects:read` for projects and sprints; `settings:manage` for audit, token and webhook entries) and
  meets the workspace's two-factor policy, and the 30-second sweep leaves rooms whose access was lost. Notifications and
  reads go only to the recipient's `user:` room. `live:hello` holds feed positions and counts, no content.
- **Staying authorized.** Every 30 seconds each live socket is re-checked: a signed-out or revoked session is
  disconnected, workspaces the person left are dropped from its rooms, and channel rooms they can no longer read are left.
  A socket also ends when the function's maximum duration is reached.
- **Limits.** At most 10 messages per 10 seconds per socket (`chat:send`) and 30 per 10 seconds per user on the REST route;
  at most 60 events per 10 seconds per socket; typing events are accepted once every 2 seconds per channel and only from
  sockets that joined the channel; payloads over 32 kB close the connection; at most 50 joined channels per socket;
  messages are 1 to 4000 characters; every payload must be a plain object (anything else is answered `invalid_payload`).
- **Content.** Messages are plain text, stored as typed and rendered by the web app as text (never as HTML). A deleted
  message keeps only a tombstone; its text and mentions are erased. People can only edit and delete their own messages.
- **Injection.** Channel and message ids are validated as ObjectIds and cast before they reach a query; free text uses
  `$eq`; cursors only accept `<ms>_<24 hex>` or an ISO date. The channel slug is built from letters and digits only.
- **Cross-instance events.** Events travel through the capped collection `socket_io_events` in the application database;
  anyone with write access to that collection could inject events, so database credentials stay server-side as before.
- **Audit.** Creating, renaming and archiving a channel is written to the activity log (`chat.channel_created`,
  `chat.channel_updated`, `chat.channel_deleted`). Messages are not audited.

## Operating notes

- Secrets live in the host's environment settings (Vercel), never in the repository. Rotate any credential that was
  ever committed.
- Back up MongoDB with Atlas scheduled snapshots (or `mongodump`) and test a restore regularly.
