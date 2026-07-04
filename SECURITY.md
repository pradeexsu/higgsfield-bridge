# Security

## Threat model

`higgsfield-bridge` is a **local, single-user developer tool**. It binds only to
`127.0.0.1` and additionally validates the `Host` header, so it is not reachable
from other machines by default. The trust boundary is your own machine: the MCP
client (your AI agent) and the human at the dashboard are both assumed to be you.

**Do not expose the port to a network** (no `0.0.0.0` bind, no reverse proxy, no
port-forward). There is no authentication — the loopback boundary is the security.

## What the code guards against

- **Path traversal** on `/files/*` — resolved paths are asserted to stay inside the
  data directory.
- **Secret exfiltration via reference images** — `reference_images[].path` and
  `data_base64` are accepted only if the bytes are a real image (PNG/JPEG/WebP/GIF)
  and a regular file within the size cap. Non-image files (e.g. `~/.ssh/id_rsa`,
  `/etc/passwd`) and device files are rejected, so an agent can't use the bridge to
  read arbitrary files back through `/files`.
- **SSRF via reference URLs** — `reference_images[].url` must be a public `http(s)`
  URL. Localhost, private (RFC 1918), and link-local (incl. cloud-metadata
  `169.254.169.254`) hosts are rejected before the dashboard renders them.
- **Command injection** — the macOS desktop notification passes text to `osascript`
  as arguments (`on run argv`), never by string interpolation.
- **Content Security Policy** — the dashboard is served with a restrictive CSP.
- **Upload / body limits** — request bodies and uploads are size-capped.

## Known residual risks (acceptable for a local tool)

- **DNS rebinding on reference URLs** — URL host checks don't resolve DNS, so a
  public hostname that resolves to a private IP is not blocked. Only pass reference
  URLs from trusted agents.
- **Image references from arbitrary readable paths** — a `path` reference can display
  any *image* file the daemon can read. This is by design (agents pass local images);
  don't point an untrusted agent at the bridge.

## Reporting a vulnerability

Please open a private security advisory on GitHub, or email the maintainer rather
than filing a public issue for anything sensitive.
