# ADR 178 — Return control when a QA service is ready

Status — Accepted

Date — 2027-01-01

## Context

On HIVE-112 the development server was healthy while the executor kept waiting for its shell command to exit. A log redirect also made the board report a file edit. A cold build can take several minutes, and a laptop can sleep during startup.

## Decision

For isolated, supervised Unix crew runs, the HiveDeck web development scripts start the frontend and API under the execution socket described in ADR-172. The foreground launcher returns once both HTTP probes receive complete 2xx responses in the same round. Each probe has a two-second deadline. The launcher rejects occupied ports, external addresses and redirects. It stores service output in a private log.

Startup has a 20-minute budget. Set `HIVEKANBAN_QA_TIMEOUT_MS` to shorten it. After a scheduling gap or sleep the launcher allows at least two minutes for recovery. Explicit cancellation, loss of the execution socket and service exit still take effect. A failed launch signals only its own supervisor. When the execution ends the supervisor stops the process group it created.

Other repositories can use the helper supplied in `HIVEKANBAN_QA_SERVER` with their own command and local HTTP endpoints. They choose their own ports and retain their own build configuration. Use a foreground service that stays in its process group. Managed previews, interactive terminals and owner sessions keep their existing lifetimes. Set `HIVEKANBAN_QA_FOREGROUND=1` to keep a supervised HiveDeck dev command attached.

Activity labels distinguish servers, watchers and readiness checks. Active work takes priority over persistent services. These labels never authorise termination.

## Consequences

The launcher confirms readiness at a point in time. If a service fails later, the client must handle that failure. An existing server needs a bounded health check. Commands outside the launcher still depend on the executor choosing finite waits. No global inactivity timer terminates builds or restarts a turn.

Run `HIVEKANBAN_TEST_SUPERVISOR="$PWD/target/debug/server" pnpm run test:dev-isolated` after building the server to include the Unix lifecycle tests.
