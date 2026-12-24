// The way past a forgotten app password, on the locked screen. That screen draws it only on a phone that says it
// still has the old version's keys, and it goes on only past the phone's own lock. The move's screen does the rest
// (LiveMagicImport).

import { useState } from 'react';
import { History } from 'lucide-react';
import { Button } from '../../components/Button';
import { passPhoneLock, phoneLockRefusal } from '../../services/phoneLock';
import { askOldVersionAgain } from '../../store/oldVersionAgain';
import { useUnlockAtWork } from '../../store/unlockAtWork';
import { BRING_AGAIN } from './useOldVersionKept';

export function BringAgainPastPassword() {
  const atWork = useUnlockAtWork((s) => s.count > 0);
  const [refusal, setRefusal] = useState<string | null>(null);

  const press = async () => {
    setRefusal(null);
    if (await passPhoneLock()) askOldVersionAgain({ pastPassword: true });
    else setRefusal(phoneLockRefusal());
  };

  return (
    <>
      <Button block variant="secondary" icon={<History size={14} />} style={{ marginTop: 9 }} disabled={atWork} onClick={() => void press()} data-testid="live-recover-old-version">
        {BRING_AGAIN}
      </Button>
      {refusal && (
        <p role="alert" style={{ color: 'var(--warning)', fontSize: 11.5, margin: '6px 2px 0', lineHeight: 1.5 }}>
          {refusal}
        </p>
      )}
    </>
  );
}
