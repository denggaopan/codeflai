import { useEffect, useState } from 'react'

import type { AppState } from '../../../shared/contracts'

/**
 * How often the sidebar re-reads the branches. An ordinary session runs in the project
 * directory itself, so the branch under its row can change whenever the user or the agent runs
 * `git switch`; nothing announces that, so the label is polled. One cheap read-only git call per
 * qualifying project — and none at all when no row needs a branch (see branchProjectsKey).
 */
export const BRANCH_POLL_MS = 5000

/**
 * The projects whose rows show a branch — Git projects hosting at least one ordinary session —
 * as a stable string, so the polling effect restarts only when that set changes and stops
 * entirely when it is empty. Mirrors the filter ProjectService.currentBranches applies.
 */
export const branchProjectsKey = (state: AppState): string =>
  state.projects
    .filter((project) => project.repoRoot !== undefined &&
      state.sessions.some((session) => session.projectId === project.id && session.mode === 'ordinary'))
    .map((project) => project.id)
    .join('\n')

const sameBranches = (left: Record<string, string>, right: Record<string, string>): boolean => {
  const leftKeys = Object.keys(left)
  return leftKeys.length === Object.keys(right).length && leftKeys.every((key) => left[key] === right[key])
}

/**
 * Project id → current branch, or `undefined` until the first answer arrives (so a Git
 * project's rows can stay blank instead of flashing the non-Git label first). Refreshed every
 * BRANCH_POLL_MS and whenever the window regains focus; a failed read keeps the last answer.
 */
export function useProjectBranches(projectsKey: string): Record<string, string> | undefined {
  const [branches, setBranches] = useState<Record<string, string> | undefined>(undefined)

  useEffect(() => {
    if (!projectsKey) return
    let disposed = false
    let inFlight = false
    const refresh = (): void => {
      if (inFlight) return
      inFlight = true
      window.codeflai
        .getProjectBranches()
        .then((next) => {
          if (!disposed) setBranches((previous) => (previous && sameBranches(previous, next) ? previous : next))
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false
        })
    }
    refresh()
    const timer = window.setInterval(refresh, BRANCH_POLL_MS)
    window.addEventListener('focus', refresh)
    return () => {
      disposed = true
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [projectsKey])

  return branches
}
