import type { CloneProgress } from '../../shared/contracts'

/**
 * Reads the newest complete progress refresh out of a chunk of `git clone --progress` stderr.
 *
 * Git separates refreshes of one phase with \r and finished lines with \n, so a chunk holds
 * anywhere from half a refresh to dozens of them. Only the last one matters -- the earlier
 * ones were already overwritten on a terminal and would only be rendered and discarded here.
 *
 * Returns undefined when the chunk contains no complete line, which leaves the display on
 * whatever it was showing. Percentages are absent on phase announcements and summary lines;
 * callers keep the previous value rather than dropping the bar back to zero.
 */
export function parseCloneProgress(chunk: string): CloneProgress | undefined {
  const segments = chunk.split(/[\r\n]/u)
  // A chunk not ending on a separator ends mid-refresh, so its tail is a torn line.
  if (!/[\r\n]$/u.test(chunk)) segments.pop()

  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const line = segments[index]!.trim()
    if (!line) continue
    // Only a percent sign marks a percentage. Counts like "(delta 1545)" must not match.
    const percent = /(\d{1,3})%/u.exec(line)
    return percent ? { line, percent: Number(percent[1]) } : { line }
  }
  return undefined
}

/** How many of Git's closing lines a failure message keeps. */
export const CLONE_FAILURE_MAX_LINES = 6

// "Receiving objects:  42% (1553/3697)" and its siblings, with or without the "remote: " prefix.
const PROGRESS_REFRESH = /^(?:remote: )?[A-Za-z][A-Za-z ]*:\s+\d{1,3}% \(\d+\/\d+\)/u
const PROGRESS_ANNOUNCEMENT = /^(?:Cloning into |remote: Enumerating objects: |remote: Total \d)/u

/**
 * Reduces the stderr of a failed `git clone --progress` to the lines that say why it failed.
 *
 * With --progress a clone that dies late has already written hundreds of refreshes, and Node
 * puts all of stderr into the error message -- the reason ends up below several screens of
 * "Counting objects: 37%". Git states the cause last, so this keeps the closing lines that are
 * not progress. Returns undefined when nothing but progress was written.
 */
export function describeCloneFailure(stderr: string): string | undefined {
  const lines = stderr
    .split(/[\r\n]/u)
    .map((line) => line.trim())
    .filter((line) => line && !PROGRESS_REFRESH.test(line) && !PROGRESS_ANNOUNCEMENT.test(line))
  return lines.length > 0 ? lines.slice(-CLONE_FAILURE_MAX_LINES).join('\n') : undefined
}
