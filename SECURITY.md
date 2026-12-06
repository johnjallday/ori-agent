# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue.

Use GitHub's private reporting: open this repository's **Security** tab and choose
**Report a vulnerability**
([direct link](https://github.com/johnjallday/ori-agent/security/advisories/new)).
Say which release you installed, your operating system, and the steps that
reproduce the problem.

Ori is maintained by one person, so replies are best effort. There is no bug
bounty.

## Supported versions

Only the latest release receives security fixes. Ori ships often and has not
reached a stable release yet, so update to the newest release before reporting.

## What Ori protects against

Ori runs a web server on your computer and has no login: a request that reaches
that server acts as you. The protections are therefore about who can reach it.

- **Other computers.** The menu bar app and `ori-agent` answer this computer
  only. A request from another machine is refused.
- **Other websites.** A page you visit in your browser cannot make Ori do
  anything. Every request passes a guard before any route runs. It refuses, with
  `403` and the code `request_refused`:
  - a `Host` header that does not name the server, which is how a DNS-rebinding
    page arrives;
  - a request the browser marks as coming from another origin. The exceptions
    are a link that opens one of Ori's pages, and the redirect that finishes an
    OAuth sign-in.

  Origins listed in `allowed_origins` in `settings.json` are trusted and may
  call the API from another site.

Worth reporting, as examples: a web page that can make Ori act or read its data,
an agent or plugin that reaches files outside the folders it was given, a
workspace under the **Watch** policy that writes somewhere other than its memory,
and anything that exposes a stored API key or vault record.

## What it does not protect against

- **`ori-agent --allow-network`.** This serves every network interface, still
  with no login. Anyone who can reach the port can read your workspaces, spend
  your API keys through Ori, and run agents. Use it only on a network you trust,
  or put a proxy that authenticates in front of Ori and list the proxy's
  hostname in `ORI_ALLOWED_HOSTS` (comma separated). The guard against other
  websites is also weaker there: over plain `http` on a network address,
  browsers leave out the header that marks a cross-site image or link, so only
  cross-site writes and scripted reads are refused.
- **Other programs on your computer.** A program running as you can call the
  server. Ori does not authenticate local processes.
- **What you install.** MCP servers and plugins run as programs on your
  computer with your permissions. Install only ones you trust.
- **Installers your system does not trust.** No installer is notarized or
  signed with a certificate macOS or Windows trusts, so both warn the first
  time Ori opens. A Mac release may carry Ori's own self-signed signature
  ([docs/MACOS_SIGNING.md](docs/MACOS_SIGNING.md)); it only lets macOS
  recognize an update as the same app, so permissions you gave Ori carry over,
  and it is not a check by Apple. Check a download against `checksums.txt` on
  its release page.
