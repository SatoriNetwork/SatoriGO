import { useState } from 'react';

import { Button } from '../../components/Button';
import { Modal } from '../../components/Modal';
import { useLiveStore } from '../../store/liveStore';

/** Remove and Rename as a screen asks for them: one that did not happen is said there, in `notDone`. */
export function useWalletEdits() {
  const removeWallet = useLiveStore((s) => s.removeWallet);
  const renameWallet = useLiveStore((s) => s.renameWallet);
  const [failed, setFailed] = useState<{ title: string; text: string } | null>(null);
  const tell = (title: string, text: string | undefined) => {
    if (!text) return;
    // Said here, so it does not stay for the next screen that reads the store's error, as Send does.
    useLiveStore.setState({ error: null });
    setFailed({ title, text });
  };
  return {
    removeWallet: async (id: string) => tell('Not removed', await removeWallet(id)),
    renameWallet: async (id: string, name: string) => tell('Not renamed', await renameWallet(id, name)),
    notDone: failed && (
      <Modal
        title={failed.title}
        onClose={() => setFailed(null)}
        testId="wallet-not-done"
        actions={<Button onClick={() => setFailed(null)}>Close</Button>}
      >
        {failed.text}
      </Modal>
    ),
  };
}
