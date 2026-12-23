// Saving a text file the wallet made (the encrypted backup, the transactions
// CSV). The extension downloads it; the apps, whose web views cannot
// download, hand it to the phone: the iPhone's share sheet, Android's save
// dialog.

import { nativeShareFile } from '#platform-native';
import type { SavedFile } from '../platform/types';

/** Throws when the file could not be written or offered. */
export async function saveTextFile(fileName: string, text: string, type: string): Promise<SavedFile> {
  if (__NATIVE__) return nativeShareFile(fileName, text);
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return { name: fileName };
}
