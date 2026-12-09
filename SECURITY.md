# Security policy

sandcast exists to run untrusted, model-written programs safely, so sandbox escapes are the
bugs we most want to hear about.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's
[private vulnerability reporting](https://github.com/tmthyln/sandcast/security/advisories/new)
(the repository's **Security** tab → **Report a vulnerability**), not in a public issue.
Include the program (`lang` and `program`), the data it ran against if relevant, the sandcast
version, and the browser or Node version.

We aim to acknowledge reports within 14 days and to agree on a disclosure date with you once a
fix is ready.

## Supported versions

Only the latest published version receives security fixes while sandcast is below 1.0.

## Scope

In scope: anything that lets an agent-supplied `sql`, `jq` or `sh` program

- read or write anything outside the handles it was given (files, network, other origins),
- run code other than the three interpreters (JavaScript, extensions, external programs),
- change the DuckDB lockdown settings, or
- keep running past the client's timeout without the worker being restarted.

Known limitations, documented in the README and not treated as vulnerabilities on their own:

- jq's regex functions (`test`, `match`, `sub`, …) use a backtracking engine; the worker
  timeout is the backstop.
- Data returned to the agent can contain prompt-injection text. Treat tool results as data in
  your agent loop.
- `sandcast/node` runs in-process with no timeout enforcement; callers provide their own
  isolation.

Vulnerabilities in bundled dependencies (DuckDB, jq, Apache Arrow, RE2JS) are in scope when
they're reachable through sandcast; we'll also report them upstream.
