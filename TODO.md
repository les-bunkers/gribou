# Backlog

## Open

- **Sign-in question, what it leaves open.** `/auth/login` asks before a
  session goes to a site the person has not signed in on (`src/login.ts`). Three
  things remain. The answer covers a whole origin, so a host that serves several
  people's pages from one origin (a shared preview or notes service) lets each
  of those pages receive the session once the person agreed there. Nobody can
  list or withdraw the sites they agreed to (`login_sites` in the Registry). A
  person's session cannot be ended before its 14 days: only AI codes have a
  revoke (`agent_epochs`).
- **Local mode with the extension.** `npm run local -- --extension` builds the
  extension against the local server. The build is checked; the extension
  itself has not been loaded in a browser against a local server yet.
- **Worker pages.** The dashboard and the sign-in messages still use the system
  font; the widget uses Allo.

## Custom login page (replace Cloudflare Access)

Decided 2026-08-05 ("brand now, custom later"): interim fix is branding the
hosted Access page (team name, logo) in Zero Trust → Settings → Custom Pages.
The real item: own the whole login flow so reviewers never see a
`*.cloudflareaccess.com` page.

Access is only used as an email-OTP verifier + allowlist; the Worker already
mints and verifies its own session JWTs. Plan:

- `/auth/login` serves our own page (email → 6-digit code, in the deployment's
  own styling). Same redirect contract as today: back to `redirect` with
  `#annotate_token=<jwt>`, so the widget, the funnel editor's sign-in gate and
  the campaign API need zero changes.
- `POST /auth/request-code {email}`: check allowlist, generate code, store
  hashed in KV or a DO with ~10 min TTL, single-use, rate-limited per email
  and per IP.
- `POST /auth/verify {email, code}`: on match, mint the same session JWT
  (`signToken`, existing roles via `roleFor`).
- Email delivery: transactional provider TBD (Resend was the working
  candidate). Needs an account, its API key as a Worker secret, and SPF/DKIM on
  the sending domain. Deliverability is the main risk; a code in spam locks a
  reviewer out.
- Allowlist moves from the Access policy include list into Worker config
  (env var: emails and/or domains). Then delete the Access application and
  drop `CF_TEAM_DOMAIN` / `CF_ACCESS_AUD`.
