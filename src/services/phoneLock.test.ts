/**
 * @vitest-environment jsdom
 *
 * A wallet with no password, in the Android app: the phone's own lock opens it (phoneLock.ts).
 * The native side is faked; what the phone answers is set by each test.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhoneLockAnswer } from '../platform/types';

const phone = vi.hoisted(() => ({
  answers: [] as Array<PhoneLockAnswer | Error>,
  asked: [] as string[],
}));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativePhoneLock: async (reason: string) => {
    phone.asked.push(reason);
    const answer = phone.answers.shift() ?? 'failed';
    if (answer instanceof Error) throw answer;
    return answer;
  },
}));

const lock = await import('./phoneLock');
const { MemoryStorageAdapter, setStorageForTests } = await import('./storage');

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  lock.forgetPhoneLock();
  phone.answers = [];
  phone.asked = [];
});

describe("the phone's own lock, asked for a wallet with no password", () => {
  it('opens the wallet once the phone says it was passed, and names the app in its prompt', async () => {
    phone.answers = ['passed'];
    expect(await lock.passPhoneLock()).toBe(true);
    expect(phone.asked).toEqual(['Open Satori GO']);
    expect(lock.phoneLockRefusal()).toBeNull();
  });

  it('asks once in an open session, never twice', async () => {
    phone.answers = ['passed', 'cancelled'];
    expect(await lock.passPhoneLock()).toBe(true);
    expect(await lock.passPhoneLock()).toBe(true);
    expect(phone.asked).toHaveLength(1);
  });

  it('asks again after every lock', async () => {
    phone.answers = ['passed', 'cancelled'];
    await lock.passPhoneLock();
    lock.forgetPhoneLock();
    expect(await lock.passPhoneLock()).toBe(false);
    expect(phone.asked).toHaveLength(2);
  });

  it.each(['cancelled', 'failed'] as const)('keeps the wallet shut when the prompt is %s, says why, and can be asked again', async (answer) => {
    phone.answers = [answer, 'passed'];
    expect(await lock.passPhoneLock()).toBe(false);
    expect(lock.phoneLockRefusal()).toMatch(/your phone's lock/i);
    expect(lock.phoneLockRefusal()).toMatch(/try again/i);
    expect(await lock.passPhoneLock()).toBe(true);
    expect(lock.phoneLockRefusal()).toBeNull();
    expect(phone.asked).toHaveLength(2);
  });

  it('says a closed prompt and one the phone could not show in different words', async () => {
    phone.answers = ['cancelled', 'failed'];
    await lock.passPhoneLock();
    const closed = lock.phoneLockRefusal();
    await lock.passPhoneLock();
    expect(lock.phoneLockRefusal()).not.toBe(closed);
  });

  it('opens at once on a phone that has no lock, as Magic did, and such a phone is not locked for idling', async () => {
    expect(lock.phoneLockGuards()).toBe(true);
    phone.answers = ['none'];
    expect(await lock.passPhoneLock()).toBe(true);
    expect(lock.phoneLockGuards()).toBe(false);
    lock.forgetPhoneLock();
    expect(lock.phoneLockGuards()).toBe(true);
  });

  it('takes a native side that throws, or answers something unknown, for a failure: shut, and asked again', async () => {
    phone.answers = [new Error('no plugin'), 'open sesame' as PhoneLockAnswer, 'passed'];
    expect(await lock.passPhoneLock()).toBe(false);
    expect(await lock.passPhoneLock()).toBe(false);
    expect(lock.phoneLockRefusal()).toMatch(/could not check/i);
    expect(await lock.passPhoneLock()).toBe(true);
  });

  it('shows one prompt when two things ask at the same moment', async () => {
    phone.answers = ['passed', 'cancelled'];
    const both = await Promise.all([lock.passPhoneLock(), lock.passPhoneLock()]);
    expect(both).toEqual([true, true]);
    expect(phone.asked).toHaveLength(1);
  });
});

describe('"Not now" on the offer of an app password', () => {
  it('is kept, so the next open does not offer again', async () => {
    expect(await lock.offerDeclined()).toBe(false);
    await lock.declineOffer();
    expect(await lock.offerDeclined()).toBe(true);
  });
});
