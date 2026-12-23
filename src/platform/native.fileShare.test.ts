/**
 * @vitest-environment jsdom
 *
 * Saving a file (native.ts's nativeShareFile): whether it was saved, and what it is called.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

let platform = 'android';
const share = vi.fn<(options: { fileName: string; text: string }) => Promise<{ completed: boolean; name?: string }>>();

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => platform },
  CapacitorHttp: {},
  registerPlugin: (name: string) => (name === 'FileShare' ? { share } : {}),
}));
vi.mock('@capacitor/preferences', () => ({ Preferences: {} }));
vi.mock('@capacitor/haptics', () => ({ Haptics: {}, ImpactStyle: {}, NotificationType: {} }));

/** native.ts reads which phone it is on once, as it loads. */
async function save(phone: 'android' | 'ios') {
  platform = phone;
  vi.resetModules();
  return (await import('./native')).nativeShareFile('backup.json', '{}');
}

beforeEach(() => share.mockReset());

describe('A file saved on Android', () => {
  it('is called what the save answered, not what was asked', async () => {
    share.mockResolvedValue({ completed: true, name: 'backup (1).json' });
    expect(await save('android')).toEqual({ name: 'backup (1).json' });
    expect(share.mock.calls).toEqual([[{ fileName: 'backup.json', text: '{}' }]]);
  });

  it('has no name where the save answered none', async () => {
    share.mockResolvedValue({ completed: true });
    expect(await save('android')).toEqual({ name: null });
  });

  it('is not saved when the dialog is closed', async () => {
    share.mockResolvedValue({ completed: false });
    expect(await save('android')).toBe(false);
  });
});

describe('A file sent from the iPhone', () => {
  it('goes by the name asked: its sheet says none', async () => {
    share.mockResolvedValue({ completed: true });
    expect(await save('ios')).toEqual({ name: 'backup.json' });
  });

  it('is not saved when the sheet is closed', async () => {
    share.mockResolvedValue({ completed: false });
    expect(await save('ios')).toBe(false);
  });
});
