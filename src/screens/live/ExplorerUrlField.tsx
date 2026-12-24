import { useState } from 'react';
import { TextField } from '../../components/TextField';
import { useLiveStore } from '../../store/liveStore';

/** Settings' block explorer address. What the store refuses stays in the box with the reason, the saved one
 *  still in use. An emptied box stays empty, the chain's own explorer in use. */
export function ExplorerUrlField() {
  const saved = useLiveStore((s) => s.explorerUrlTemplate);
  const save = useLiveStore((s) => s.setExplorerUrlTemplate);
  // The box where it is not the saved address: refused, or emptied.
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <TextField
      label="Block explorer URL"
      placeholder="https://example.com/tx/{txid}"
      value={typed ?? saved}
      onChange={(e) => {
        const text = e.target.value;
        setTyped(save(text) && text.trim() ? null : text);
      }}
      testId="live-explorer-input"
      error={
        typed?.trim() && typed !== saved
          ? 'Not saved: it needs to start with https:// and have {txid} in it.'
          : undefined
      }
      hint="Use {txid} where the transaction id should go."
    />
  );
}
