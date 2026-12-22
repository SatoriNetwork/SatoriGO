// THE CAMERA SAID NO TO, on the Android app: what a scan rejects with (native.ts's nativeScanQr), said at the field or
// button it concerns, with the one button that asks again or opens Settings. Allowed there, the scan goes on by itself.

import { useEffect, useRef, useState } from 'react';
import { nativeCamera } from '#platform-native';
import { Button } from '../../components/Button';
import type { CameraRefusal } from '../../platform/types';

/** What a scan's rejection leaves to do, when it was for the camera. */
export const cameraRefusal = (err: unknown): CameraRefusal | undefined => (err as { camera?: CameraRefusal }).camera;

/** The refusal a screen shows; `scanAgain` runs once the camera is allowed after all. A screen clears it as it scans. */
export function useCameraRefusal(scanAgain: () => void) {
  const [refused, setRefused] = useState<CameraRefusal | null>(null);
  const again = useRef(scanAgain);
  again.current = scanAgain;
  useEffect(() => {
    if (!refused) return;
    // A screen gone by the time the phone answers (the wallet locked meanwhile) opens no scanner.
    let here = true;
    const back = () =>
      void nativeCamera.allowed().then((yes) => {
        if (!here || !yes) return;
        here = false;
        setRefused(null);
        again.current();
      });
    window.addEventListener('satori-resume', back);
    return () => {
      here = false;
      window.removeEventListener('satori-resume', back);
    };
  }, [refused]);
  return [refused, setRefused] as const;
}

const WORDS: Record<CameraRefusal, string> = {
  ask: 'Satori needs your camera to scan the code.',
  settings:
    'Satori is not allowed your camera, so it cannot scan. In settings, tap Permissions, then Camera, then Allow only while using the app.',
};

export function CameraRefused({
  refused,
  askLabel,
  onAsk,
  variant = 'secondary',
  disabled,
}: {
  refused: CameraRefusal;
  askLabel: string;
  onAsk: () => void;
  variant?: 'primary' | 'secondary';
  disabled?: boolean;
}) {
  const settings = refused === 'settings';
  return (
    <div data-testid="live-camera-refused">
      <div className="banner warning" style={{ marginTop: 10 }}>
        {WORDS[refused]}
      </div>
      <Button
        type="button"
        block
        variant={variant}
        style={{ marginTop: 8, marginBottom: 8 }}
        disabled={disabled}
        onClick={settings ? () => void nativeCamera.openSettings() : onAsk}
      >
        {settings ? 'Open settings' : askLabel}
      </Button>
    </div>
  );
}
