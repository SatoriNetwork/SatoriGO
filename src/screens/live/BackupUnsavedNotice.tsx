// Home's word of a backup file that was not saved and that nothing has yet said so of (store/backupMark.ts):
// the app was closed, or its lock took the form down, while the file's place was being chosen. It stays until
// closed.

import { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { BACKUP_NOT_SAVED, forgetBackupMark, lookForUnsavedBackup, useBackupMark } from '../../store/backupMark';

export function BackupUnsavedNotice() {
  const untold = useBackupMark((s) => s.untold);
  useEffect(() => {
    void lookForUnsavedBackup();
  }, []);
  if (!untold) return null;
  return (
    <div className="banner warning" style={{ marginBottom: 10, alignItems: 'flex-start' }}>
      <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
      <span style={{ flex: 1, minWidth: 0 }} data-testid="live-backup-unsaved">
        {BACKUP_NOT_SAVED}
      </span>
      <button
        type="button"
        className="icon-btn"
        onClick={() => void forgetBackupMark()}
        aria-label="Dismiss"
        data-testid="live-backup-unsaved-dismiss"
        style={{ flexShrink: 0 }}
      >
        <X size={13} />
      </button>
    </div>
  );
}
