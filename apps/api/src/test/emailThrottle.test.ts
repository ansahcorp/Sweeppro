// Email-sending endpoints must have their own budget: the global limiter is
// 120/min, which would let one caller flood an inbox. Hermetic — pure function
// with an injected clock.
import { describe, it, expect, beforeEach } from 'vitest';
import { allowEmailSend, resetEmailThrottle } from '../emailThrottle.js';

const T0 = 1_700_000_000_000;

describe('email send throttle', () => {
  beforeEach(() => resetEmailThrottle());

  it('allows `max` sends then blocks inside the window', () => {
    for (let i = 0; i < 5; i++) {
      expect(allowEmailSend('ip:1', 5, 60_000, T0 + i), `send ${i + 1}`).toBe(true);
    }
    expect(allowEmailSend('ip:1', 5, 60_000, T0 + 10)).toBe(false);
  });

  it('re-allows once the window expires', () => {
    expect(allowEmailSend('ip:1', 1, 60_000, T0)).toBe(true);
    expect(allowEmailSend('ip:1', 1, 60_000, T0 + 1)).toBe(false);
    expect(allowEmailSend('ip:1', 1, 60_000, T0 + 60_001)).toBe(true);
  });

  it('keeps keys independent, so one target cannot exhaust another', () => {
    expect(allowEmailSend('to:a@x.test', 1, 60_000, T0)).toBe(true);
    expect(allowEmailSend('to:a@x.test', 1, 60_000, T0)).toBe(false);
    expect(allowEmailSend('to:b@x.test', 1, 60_000, T0)).toBe(true);
  });
});
