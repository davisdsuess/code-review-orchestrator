import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  withRetry,
  withTimeout,
  ReviewError,
  ErrorCodes,
  formatError,
  isReviewError,
  RateLimiter
} from '../src/utils/index.js';

afterEach(() => {
  // Order matters: restore spies first (a setTimeout spy wraps the fake timer),
  // then switch back to real timers.
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('withRetry', () => {
  it('returns the first successful result without waiting', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    await expect(withRetry(fn, 3, 1)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries transient failures and then succeeds', async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce(new Error('503'))
      .mockRejectedValueOnce(new Error('503'))
      .mockResolvedValue('ok');
    await expect(withRetry(fn, 3, 1)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('throws RETRY_EXHAUSTED with the last error after all attempts', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('still down'));
    const err = await withRetry(fn, 3, 1).catch(e => e);
    expect(isReviewError(err)).toBe(true);
    expect(err.code).toBe(ErrorCodes.RETRY_EXHAUSTED);
    expect(err.message).toContain('still down');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('backs off exponentially with up to 100 ms jitter', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // jitter = 50 ms
    const fn = vi.fn().mockRejectedValue(new Error('x'));
    const spy = vi.spyOn(globalThis, 'setTimeout');
    const p = withRetry(fn, 4, 1000).catch(e => e);
    await vi.runAllTimersAsync();
    await p;
    const delays = spy.mock.calls.map(c => c[1]);
    expect(delays).toEqual([1050, 2050, 4050]); // 1000*2^0, 2^1, 2^2 + jitter; no wait after the last attempt
  });

  it('does not retry configuration errors', async () => {
    const fn = vi.fn().mockRejectedValue(new ReviewError('bad config', ErrorCodes.INVALID_CONFIG));
    await expect(withRetry(fn, 5, 1)).rejects.toMatchObject({ code: ErrorCodes.INVALID_CONFIG });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('withTimeout', () => {
  it('returns the result when the function is fast enough', async () => {
    await expect(withTimeout(async () => 42, 1000)).resolves.toBe(42);
  });

  it('rejects with AGENT_TIMEOUT and the limit in metadata when too slow', async () => {
    vi.useFakeTimers();
    const slow = () => new Promise(resolve => setTimeout(() => resolve('late'), 10_000));
    const p = withTimeout(slow, 500, 'too slow').catch(e => e);
    await vi.advanceTimersByTimeAsync(600);
    const err = await p;
    expect(err).toBeInstanceOf(ReviewError);
    expect(err.code).toBe(ErrorCodes.AGENT_TIMEOUT);
    expect(err.metadata).toEqual({ timeoutMs: 500 });
    expect(err.message).toBe('too slow');
  });

  it('passes through the function\'s own error', async () => {
    await expect(withTimeout(async () => { throw new Error('boom'); }, 1000)).rejects.toThrow('boom');
  });

  it('clears its timer so nothing is left pending', async () => {
    vi.useFakeTimers();
    await withTimeout(async () => 'fast', 60_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('formatError', () => {
  it('formats ReviewError, Error and other values', () => {
    expect(formatError(new ReviewError('m', ErrorCodes.PR_NOT_FOUND))).toBe('[PR_NOT_FOUND] m');
    expect(formatError(new Error('plain'))).toBe('plain');
    expect(formatError('text')).toBe('text');
  });
});

describe('RateLimiter', () => {
  it('allows requests within all limits', () => {
    const rl = new RateLimiter({ maxRequestsPerMinute: 2, maxTokensPerMinute: 1000, maxConcurrent: 2 });
    expect(rl.canProceed(500)).toBe(true);
  });

  it('tracks requests and tokens in the window', async () => {
    const rl = new RateLimiter({ maxRequestsPerMinute: 10, maxTokensPerMinute: 1000, maxConcurrent: 5 });
    await rl.acquire(300);
    await rl.acquire(200);
    expect(rl.getStatus()).toMatchObject({ activeRequests: 2, requestsInWindow: 2, tokensInWindow: 500, availableTokens: 500 });
  });

  it('blocks when the token budget would be exceeded', async () => {
    const rl = new RateLimiter({ maxRequestsPerMinute: 10, maxTokensPerMinute: 1000, maxConcurrent: 5 });
    await rl.acquire(900);
    expect(rl.canProceed(200)).toBe(false);
    expect(rl.canProceed(100)).toBe(true);
  });

  it('blocks when the request count is reached', async () => {
    const rl = new RateLimiter({ maxRequestsPerMinute: 2, maxTokensPerMinute: 1e6, maxConcurrent: 5 });
    await rl.acquire(1); rl.release();
    await rl.acquire(1); rl.release();
    expect(rl.canProceed(1)).toBe(false);
  });

  it('forgets requests older than 60 s (sliding window)', async () => {
    vi.useFakeTimers();
    const rl = new RateLimiter({ maxRequestsPerMinute: 1, maxTokensPerMinute: 1e6, maxConcurrent: 5 });
    await rl.acquire(1); rl.release();
    expect(rl.canProceed(1)).toBe(false);
    vi.advanceTimersByTime(60_001);
    expect(rl.canProceed(1)).toBe(true);
    expect(rl.getStatus().requestsInWindow).toBe(0);
  });

  it('waits for the window to free up instead of failing', async () => {
    vi.useFakeTimers();
    const rl = new RateLimiter({ maxRequestsPerMinute: 1, maxTokensPerMinute: 1e6, maxConcurrent: 5 });
    await rl.acquire(1); rl.release();
    let done = false;
    const p = rl.acquire(1).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(31_000);
    await p;
    expect(done).toBe(true);
  });

  it('limits concurrency and hands the slot to the next waiter on release', async () => {
    const rl = new RateLimiter({ maxRequestsPerMinute: 100, maxTokensPerMinute: 1e6, maxConcurrent: 1 });
    await rl.acquire(1);
    let second = false;
    const p = rl.acquire(1).then(() => { second = true; });
    await new Promise(r => setTimeout(r, 20));
    expect(second).toBe(false);
    rl.release();
    await p;
    expect(second).toBe(true);
    expect(rl.getStatus().activeRequests).toBe(1);
  });

  it('release updates the last record with the actual token count', async () => {
    const rl = new RateLimiter({ maxRequestsPerMinute: 10, maxTokensPerMinute: 1e6, maxConcurrent: 2 });
    await rl.acquire(1000);
    rl.release(4321);
    expect(rl.getStatus().tokensInWindow).toBe(4321);
  });
});
