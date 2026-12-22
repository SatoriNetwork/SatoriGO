/**
 * @vitest-environment jsdom
 *
 * A recipient field's scan button when the camera is said no to: what is said stands at the field,
 * with the one button that asks again or opens Settings, and allowed there the scan goes on.
 */

import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FieldWithScan } from './ScanQrField';
import { nativeCamera, nativeScanQr } from '#platform-native';

vi.mock('#platform-native', () => ({
  nativeHaptic: vi.fn(),
  nativeScanQr: vi.fn(),
  nativeCamera: { allowed: vi.fn(), openSettings: vi.fn() },
}));

const scan = vi.mocked(nativeScanQr);
const camera = vi.mocked(nativeCamera);
const refused = (left: 'ask' | 'settings') =>
  Object.assign(new Error('Camera access is off for Satori.'), { camera: left });

const onError = vi.fn();
function Recipient() {
  const [to, setTo] = useState('');
  return (
    <FieldWithScan
      label="Recipient address"
      value={to}
      onChange={(e) => setTo(e.target.value)}
      testId="to"
      onScan={setTo}
      onError={onError}
      scanTestId="scan"
    />
  );
}
const show = () =>
  render(
    <StrictMode>
      <Recipient />
    </StrictMode>,
  );

const tap = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};
const comeBack = async () => {
  await act(async () => {
    window.dispatchEvent(new Event('satori-resume'));
  });
};
const value = () => (screen.getByTestId('to') as HTMLInputElement).value;

beforeEach(() => {
  camera.allowed.mockResolvedValue(false);
  camera.openSettings.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('the camera said no to', () => {
  it('says so at the field and asks again from there', async () => {
    scan.mockRejectedValueOnce(refused('ask')).mockResolvedValueOnce('EXyz');
    show();
    await tap('Scan a QR code');
    expect(screen.getByTestId('live-camera-refused')).toHaveTextContent('Satori needs your camera to scan the code.');
    expect(screen.getByTestId('live-camera-refused').textContent).not.toMatch(/settings/i);
    expect(onError).not.toHaveBeenCalled();

    await tap('Allow camera');
    expect(value()).toBe('EXyz');
    expect(screen.queryByTestId('live-camera-refused')).toBeNull();
  });

  it('opens Settings where Android will not ask, names the taps, and scans on the way back', async () => {
    scan.mockRejectedValueOnce(refused('settings')).mockResolvedValueOnce('EXyz');
    show();
    await tap('Scan a QR code');
    expect(screen.getByTestId('live-camera-refused')).toHaveTextContent(
      'In settings, tap Permissions, then Camera, then Allow only while using the app.',
    );
    await tap('Open settings');
    expect(camera.openSettings).toHaveBeenCalled();

    await comeBack(); // without allowing: nothing changes
    expect(scan).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('live-camera-refused')).toBeInTheDocument();

    camera.allowed.mockResolvedValue(true);
    await comeBack();
    expect(scan).toHaveBeenCalledTimes(2);
    expect(value()).toBe('EXyz');
    expect(screen.queryByTestId('live-camera-refused')).toBeNull();
  });

  // Back from Settings to a wallet due to lock: the screen is gone before the answer is.
  it('opens no scanner over the lock screen', async () => {
    scan.mockRejectedValueOnce(refused('settings'));
    let answer: (yes: boolean) => void = () => undefined;
    camera.allowed.mockImplementation(() => new Promise<boolean>((done) => (answer = done)));
    const view = show();
    await tap('Scan a QR code');
    await comeBack();
    view.unmount();
    await act(async () => answer(true));
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it('puts nothing in the field unless a code was read: said no, closed, or failed', async () => {
    const failure = 'The scanner could not read a code. Try again, or paste the address.';
    scan.mockRejectedValueOnce(refused('ask')).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error(failure));
    show();
    fireEvent.change(screen.getByTestId('to'), { target: { value: 'typed' } });

    await tap('Scan a QR code'); // said no
    await tap('Allow camera'); // closed
    await tap('Scan a QR code'); // failed

    expect(value()).toBe('typed');
    // Only the failure is the screen's to say.
    expect(onError.mock.calls).toEqual([[failure]]);
    expect(screen.queryByTestId('live-camera-refused')).toBeNull();
  });
});
