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

  // Not on the open app's beat: a route that is down, or not yet there, would be asked over and over by every phone.
  it('keeps the times where the Service did not take them, and tells them again only when something happens', async () => {
    send.mockRejectedValue(new Error('unreachable'));
    await expect(report({ status })).rejects.toThrow('unreachable');
    await report({ status }); // the beat: nothing has happened
    expect(send).toHaveBeenCalledTimes(1);
    report.again(); // the app opened or brought back
    await expect(report({ status })).rejects.toThrow('unreachable');
    await expect(report({ status, answered: true })).rejects.toThrow('unreachable'); // the day's job
    await expect(report({ status: { ...status, minute: 601 } })).rejects.toThrow('unreachable'); // what it says changed
    expect(send).toHaveBeenCalledTimes(4);
    expect(native.told).not.toHaveBeenCalled();
    send.mockResolvedValue({});
    report.again();
    await report({ status });
    expect(sent().at(-1).starts).toEqual(phone.starts);
    expect(native.told).toHaveBeenCalledTimes(1);
  });

  it('tells the same thing once, and a change of it again', async () => {
    await Promise.all([report({ status }), report({ status })]);
    expect(send).toHaveBeenCalledTimes(1);
    report.again();
    await report({ status, answered: true }); // taken already: no event sends it again
    await report({ status: { ...status, minute: 601 } });
    expect(send).toHaveBeenCalledTimes(2);
  });
});
