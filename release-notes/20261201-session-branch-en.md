# Codeflai Release Notes — 0.38.0 / 2026-12-01

## Overview

A session that runs directly in the project folder now shows the project's current branch under its title in the sidebar, instead of the generic "Ordinary session".

## What's New

### Ordinary sessions show the current branch

- **Why it matters:** A session started without a new worktree runs in the project folder itself, and the sidebar only said "Ordinary session". There was no way to see which branch the agent was working on without switching to the terminal and checking.
- **What it is:** When the project is a Git repository, the line under such a session's title shows the branch the project is currently on:
  - If you or the agent switch branches in the project, the sidebar follows within a few seconds, and refreshes right away when you come back to the Codeflai window.
  - When no branch is checked out, it shows the short ID of the current commit.
  - Projects that are not Git repositories still show "Ordinary session".
- **When to use it:**
  - You started a session on the main branch and want to make sure the agent has not moved to another branch on its own.
  - Several sessions are open in one project and you want to tell at a glance which ones run in the project folder, and on which branch.
- **Where to find it:** Nothing to set up. After updating, it appears in the session list on the left. Sessions with a new worktree still show the worktree name, which is also their branch name.

## Tips & Guidelines

- Hover over a branch name to see it in full when a long name is cut off.
- Upgrading to this version does **not** restart running sessions.

## Feedback & Support

If you run into problems after updating, please open an issue: https://github.com/denggaopan/codeflai/issues
