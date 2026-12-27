// The device's small store (device.js): what the site keeps in localStorage.
import { describe, expect, test, vi } from 'vitest';
import { get, set } from './device.js';

describe('the device store: get and set, with no setup', () => {
  test('a key never set is null', () => {
    expect(get('nothing')).toBe(null);
  });

  test('a string set is read back at once, the last one wins, and other keys keep theirs', () => {
    set('a', 'one');
    set('b', '');
    set('a', 'two');
    expect([get('a'), get('b')]).toEqual(['two', '']);
  });

  test('null removes; removing what is not there is fine', () => {
    set('c', 'x');
    set('c', null);
    set('never', null);
    expect(get('c')).toBe(null);
  });

  test('what is not a string is kept as one, as localStorage keeps it', () => {
    set('d', 1798000000);
    expect(get('d')).toBe('1798000000');
  });
});

describe("the phone's file", () => {
  test("is satori-device.db in the app's own files folder, never its cache", async () => {
    const opened = [];
    vi.doMock('@op-engineering/op-sqlite', () => ({
      ANDROID_FILES_PATH: '/the/files',
      Storage: class { constructor(options) { opened.push(options); } },
    }));
    const { openStorage } = await import('./device-phone.js');
    openStorage();
    expect(opened).toEqual([{ name: 'satori-device.db', location: '/the/files' }]);
  });
});
