// A recipient field with a camera button inside it, in the phone apps only. A scanned code fills the field with its
// address (services/scanAddress.ts); the send screen validates it like anything typed. A camera said no to is told
// under the field (CameraRefused.tsx).
import { useState } from 'react';
import { ScanLine } from 'lucide-react';
import { nativeHaptic, nativeScanQr } from '#platform-native';
import { TextField, type TextFieldProps } from '../../components/TextField';
import { addressFromScan } from '../../services/scanAddress';
import { CameraRefused, cameraRefusal, useCameraRefusal } from './CameraRefused';

interface ScanQrFieldProps extends Omit<TextFieldProps, 'suffixEl' | 'onError'> {
  onScan: (address: string) => void;
  onError: (message: string) => void;
  scanTestId: string;
}

export function ScanQrField({ onScan, onError, scanTestId, ...field }: ScanQrFieldProps) {
  if (!__NATIVE__) return <TextField {...field} />;
  return <FieldWithScan {...field} onScan={onScan} onError={onError} scanTestId={scanTestId} />;
}

export function FieldWithScan({ onScan, onError, scanTestId, ...field }: ScanQrFieldProps) {
  const [busy, setBusy] = useState(false);
  const scan = async () => {
    if (busy) return;
    setBusy(true);
    setRefused(null);
    try {
      const text = await nativeScanQr();
      if (text) {
        nativeHaptic('success');
        onScan(addressFromScan(text));
      }
    } catch (err) {
      const refusal = cameraRefusal(err);
      if (refusal) setRefused(refusal);
      else onError(err instanceof Error ? err.message : 'The scanner could not start.');
    } finally {
      setBusy(false);
    }
  };
  const [refused, setRefused] = useCameraRefusal(() => void scan());
  return (
    <>
      <TextField
        {...field}
        suffixEl={
          <button
            type="button"
            className="icon-btn"
            onClick={() => void scan()}
            disabled={busy}
            aria-label="Scan a QR code"
            title="Scan a QR code"
            data-testid={scanTestId}
          >
            <ScanLine size={18} />
          </button>
        }
      />
      {refused && <CameraRefused refused={refused} askLabel="Allow camera" onAsk={() => void scan()} disabled={busy} />}
    </>
  );
}
