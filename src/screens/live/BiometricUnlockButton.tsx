// The Face ID button under a lock screen's Unlock button (useBiometricUnlock.ts),
// and the note that says why Face ID went away when it did.
import { Button } from '../../components/Button';
import { biometryLabel, type BiometryKind } from '../../services/biometricUnlock';

export function BiometricUnlockButton({
  kind,
  busy,
  note,
  run,
}: {
  kind: BiometryKind | null;
  busy: boolean;
  note: string | null;
  run: () => Promise<void>;
}) {
  if (!kind && !note) return null;
  return (
    <>
      {kind && (
        <Button
          type="button"
          variant="secondary"
          block
          loading={busy}
          style={{ marginTop: 10 }}
          onClick={() => void run()}
          data-testid="live-biometric-unlock"
        >
          Unlock with {biometryLabel(kind)}
        </Button>
      )}
      {note && (
        <p className="text-faint" style={{ fontSize: 11, margin: '10px 2px 0', lineHeight: 1.5 }} data-testid="live-biometric-note">
          {note}
        </p>
      )}
    </>
  );
}
