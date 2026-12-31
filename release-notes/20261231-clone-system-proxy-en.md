# Codeflai Release Notes — 0.38.1 / 2026-12-31

## Overview

Cloning a repository from inside Codeflai now uses the proxy set in your system settings, and a failed clone shows the reason instead of pages of progress output.

## Fixes

### Clone uses the system proxy

- **What went wrong:** On a computer that reaches its Git server through a proxy, "Clone and open" could fail partway through a large repository, while the same clone worked in a terminal. Codeflai started from the Start menu did not pick up the proxy that the terminal uses, so it connected directly and the transfer was cut off.
- **What changed:** When no proxy is set for Codeflai, it now looks up the proxy from your system settings and uses it for the clone. This applies to `https://` and `http://` repository addresses.
- **What stays the same:** A proxy you configured in Git itself, or through the `HTTP_PROXY` / `HTTPS_PROXY` variables, still takes priority. Addresses your system settings exclude from the proxy are still reached directly.

### A failed clone shows why it failed

- **What went wrong:** When a clone failed, the dialog showed the full command and every progress line Git had printed. The actual reason was at the very bottom, several screens down.
- **What changed:** The dialog now shows only the last few lines in which Git states the problem, for example `git clone failed: fatal: Authentication failed`.

## Tips & Guidelines

- If a clone still fails after updating, the message in the dialog is now the place to look first. It tells you whether the problem is the network, the sign-in, or the address.
- Upgrading to this version does **not** restart running sessions.

## Feedback & Support

If you run into problems after updating, please open an issue: https://github.com/denggaopan/codeflai/issues
