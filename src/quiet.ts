/** Six minutes with no new work on the screen. A spinner is not work, and TX never stops the AI. */
export const QUIET_MS = 6 * 60 * 1000;
/** A long command may write without new words for this long. A stuck AI redraws its spinner for hours. */
export const PROGRESS_MS = 20 * 60 * 1000;

export function quietText(input: {
  status: string;
  limited: boolean;
  progress?: boolean;
  wroteAt?: number;
  activeAt?: number;
  now?: number;
}): string {
  const now = input.now ?? Date.now();
  if (input.status !== 'working' || input.limited) return '';
  // A known long command that is still writing is not quiet, even when the words on screen stay the same.
  if (input.progress && input.wroteAt !== undefined && now - input.wroteAt < QUIET_MS && (input.activeAt === undefined || now - input.activeAt < PROGRESS_MS)) return '';
  if (input.activeAt === undefined || now - input.activeAt < QUIET_MS) return '';
  const min = Math.max(6, Math.floor((now - input.activeAt) / 60000));
  return `no activity for ${min} min`;
}
