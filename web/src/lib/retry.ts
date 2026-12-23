// Work through a list one item at a time, then go back to the ones that failed.

export const RETRY_MS = 60_000;

/**
 * Runs each job in order. While any have failed, tries those again every minute.
 * `onError` gets the last failure's message, or null once everything has worked.
 * Returns a function that stops it.
 */
export function runWithRetry<T>(jobs: T[], run: (job: T, stopped: () => boolean) => Promise<void>, onError: (message: string | null) => void) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pass = async (todo: T[]) => {
    const failed: T[] = [];
    let message: string | null = null;
    for (const job of todo) {
      if (stopped) return;
      try {
        await run(job, () => stopped);
      } catch (err) {
        failed.push(job);
        message = (err as Error).message;
        if (!stopped) onError(message);
      }
    }
    if (stopped) return;
    onError(message);
    if (failed.length) timer = setTimeout(() => pass(failed), RETRY_MS);
  };
  pass(jobs);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
