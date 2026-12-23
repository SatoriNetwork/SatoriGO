// A BACKUP FILE ASKED FOR AND NOT KNOWN TO BE SAVED. Android can kill the app while its save dialog is up, and
// the app that starts again knows nothing of the save: this mark is what it goes by, to say once that there is no
// file. It says that and no more, no name, no password and nothing of the wallets.
//
// The apps alone keep it: a browser's download gives no answer to wait for.

import { create } from 'zustand';
import { getStorage } from '../services/storage';

export const BACKUP_NOT_SAVED = 'The backup file was not saved. Make it again and choose where to keep it.';

const KEY = 'backupUnsaved';

/** A save this run of the app still waits on: its mark is not yet news. */
let underWay = false;

/** `untold`: a save did not finish and nothing on screen has said so. */
export const useBackupMark = create<{ untold: boolean }>(() => ({ untold: false }));

export async function backupAsked(): Promise<void> {
  underWay = true;
  useBackupMark.setState({ untold: false });
  // A mark that cannot be written is no reason to refuse the save.
  if (__NATIVE__) await getStorage().set(KEY, true).catch(() => undefined);
}

/** The save has answered. `known`: the file is there, or the person has just been told it is not. */
export async function backupAnswered(known: boolean): Promise<void> {
  underWay = false;
  if (known) await forgetBackupMark();
  else useBackupMark.setState({ untold: true });
}

export async function lookForUnsavedBackup(): Promise<void> {
  const left = await getStorage().get<boolean>(KEY).catch(() => undefined);
  if (left && !underWay) useBackupMark.setState({ untold: true });
}

export async function forgetBackupMark(): Promise<void> {
  useBackupMark.setState({ untold: false });
  await getStorage().remove(KEY).catch(() => undefined);
}
