// What the phone tells the Satori Service for its ring on a late day, and when.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRingReport } from './ring.js';

let phone, native, send, report;
const status = { on: true, minute: 600, next: 1_800_000_000 };

beforeEach(() => {
  phone = { fid: 'this-phone', tz: 'Europe/Paris', starts: [{ set: 1, ended: 2, how: 'answered' }] };
  native = { phone: vi.fn(async () => JSON.stringify(phone)), told: vi.fn(async () => {}) };
  send = vi.fn(async () => ({}));
  report = createRingReport({ native, send });
});

const sent = () => send.mock.calls.map(([body]) => body);

describe('the phone told to the Satori Service', () => {
  it('says its push id, its time zone, when the run is due and the kept times, and lets those go', async () => {
    await report({ status, answered: true });
    expect(native.phone).toHaveBeenCalledWith(true);
    expect(sent()).toEqual([{ fid: 'this-phone', tz: 'Europe/Paris', minute: 600, next: 1_800_000_000, starts: phone.starts }]);
    expect(native.told).toHaveBeenCalledWith(JSON.stringify(phone));
  });

  it('tells nothing where there is no push', async () => {
    delete phone.fid;
    await report({ status });
    expect(send).not.toHaveBeenCalled();
    expect(native.told).not.toHaveBeenCalled();
  });

  // native.phone registers the phone with Google's push: not before the run is wanted.
  it('tells and registers nothing while the run has never had a time, and midnight is one', async () => {
    await report({ status: { on: true, minute: null, next: null } });
    await report({ status: { on: false, minute: null, next: null }, paused: true, answered: true });
    expect(native.phone).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    await report({ status: { ...status, minute: 0 } });
    expect(sent().map((b) => b.minute)).toEqual([0]);
  });

  it('asks to be rung no more with the run off, or predictions to the Service paused', async () => {
    await report({ status: { ...status, on: false, next: null } });
    await report({ status, paused: true });
    expect(sent().map((b) => b.minute)).toEqual([null, null]);
  });

  it('keeps the times where the Service did not take them, and tells them again', async () => {
    send.mockRejectedValueOnce(new Error('unreachable'));
    await expect(report({ status })).rejects.toThrow('unreachable');
    expect(native.told).not.toHaveBeenCalled();
    await report({ status });
    expect(send).toHaveBeenCalledTimes(2);
    expect(native.told).toHaveBeenCalledTimes(1);
  });

  it('tells the same thing once, and a change of it again', async () => {
    await Promise.all([report({ status }), report({ status })]);
    expect(send).toHaveBeenCalledTimes(1);
    await report({ status: { ...status, minute: 601 } });
    expect(send).toHaveBeenCalledTimes(2);
  });
});
