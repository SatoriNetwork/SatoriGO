// The camera button inside a recipient field, in the iOS app only. It fills
// the field with the address of a scanned code (services/scanAddress.ts);
// the send screen validates it like anything typed.
import { useState } from 'react';
import { ScanLine } from 'lucide-react';
import { nativeHaptic, nativeScanQr } from '#platform-native';
import { addressFromScan } from '../../services/scanAddress';

export function ScanQrButton({ onScan, onError, testId }: { onScan: (address: string) => void; onError: (message: string) => void; testId: string }) {
  const [busy, setBusy] = useState(false);
  if (!__NATIVE__) return null;
  const scan = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const text = await nativeScanQr();
      if (text) {
        nativeHaptic('success');
        onScan(addressFromScan(text));
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'The scanner could not start.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      className="icon-btn"
      onClick={() => void scan()}
      disabled={busy}
      aria-label="Scan a QR code"
      title="Scan a QR code"
      data-testid={testId}
    >
      <ScanLine size={18} />
    </button>
  );
}
