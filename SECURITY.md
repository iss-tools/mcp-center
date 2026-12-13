# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities (such as policy-guard bypasses, path traversal, command injection, or relay authentication issues) through public GitHub Issues.

Instead, report them privately via **GitHub Security Advisories** (**Security → Advisories → Report a vulnerability** on this repository). Include:

- A clear description of the vulnerability and its potential impact.
- Minimal reproduction steps or a proof-of-concept payload.
- Affected version / commit hash and deployment mode (local CLI, Electron desktop, or Docker).

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.

## Deployment Security Notes

- **Control Console Authentication**: The local web console and `/api/*` endpoints are designed for `127.0.0.1` or trusted private networks and do **not** include built-in user login. If you expose the console beyond localhost, always place an authenticating layer in front of it (SSH port forwarding, Tailscale/WireGuard, Cloudflare Access, or reverse-proxy authentication).
- **Docker Port Binding**: `docker-compose.yml` binds host ports to `127.0.0.1` by default (`MCP_CENTER_BIND_HOST=127.0.0.1`). Only override this to `0.0.0.0` on trusted private networks with firewall rules and explicit `MCP_CENTER_ALLOWED_HOSTS` / `MCP_CENTER_ALLOWED_ORIGINS`.
- **Policy Guard &amp; Approvals**: Keep `policy-guard` enabled with explicit `rw` / `ro` workspace roots and `ask` rules for destructive shell commands or `git push`.
