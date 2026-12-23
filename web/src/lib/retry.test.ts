import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RETRY_MS, runWithRetry } from './retry';

describe('retrying', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it('goes back for the ones that failed, and only those, until they work', async () => {
    const ran: string[] = [];
    const errors: (string | null)[] = [];
    let down = true;
    runWithRetry(
      ['a', 'b', 'c'],
      async (job) => {
        ran.push(job);
        if (job === 'b' && down) throw new Error('404');
      },
      (m) => errors.push(m),
    );
    await settle();
    expect(ran).toEqual(['a', 'b', 'c']);
    expect(errors.at(-1)).toBe('404');

    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(ran).toEqual(['a', 'b', 'c', 'b']);
    // the message stays up while it's still true
    expect(errors).not.toContain(null);

    down = false;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(ran).toEqual(['a', 'b', 'c', 'b', 'b']);
    expect(errors.at(-1)).toBeNull();

    await vi.advanceTimersByTimeAsync(10 * RETRY_MS);
    expect(ran).toHaveLength(5);
  });

  it('stops when told to, even partway through', async () => {
    const run = vi.fn(async (_job: string) => {
      throw new Error('down');
    });
    const onError = vi.fn();
    const stop = runWithRetry(['a', 'b'], run, onError);
    stop();
    await vi.advanceTimersByTimeAsync(5 * RETRY_MS);
    expect(run).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();

    const stopLater = runWithRetry(['a'], run, onError);
    await settle();
    stopLater();
    await vi.advanceTimersByTimeAsync(5 * RETRY_MS);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
