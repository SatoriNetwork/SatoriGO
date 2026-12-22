// Saving a text file the wallet made (the encrypted backup, the transactions
// CSV). The extension downloads it; the apps, whose web views cannot
// download, open the phone's share sheet.

import { nativeShareFile } from '#platform-native';

/** Answers true when the file was saved or handed off, false when the user
 *  closed the iPhone's share sheet without doing either (Android cannot tell). Throws when it could not be
 *  offered at all. */
export async function saveTextFile(fileName: string, text: string, type: string): Promise<boolean> {
  if (__NATIVE__) return nativeShareFile(fileName, text);
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return true;
}
