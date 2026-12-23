// The tool "Create an asset": its menu. Each form is a component of its own, so
// that one which was left is gone, with whatever answers it late.

import { useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import { LiveNav } from './LiveNav';
import type { ChainToolProps } from './chainTools';
import { LiveNewAsset, MintUnavailable, NEW_ASSET_BURN } from './LiveNewAsset';
import { mintChain } from './mintAsset';
import { Header } from './mintParts';

export function LiveMintAsset({ onBack }: ChainToolProps) {
  const [making, setMaking] = useState(false);

  if (making) return <LiveNewAsset onBack={() => setMaking(false)} onDone={onBack} />;
  if (mintChain() === null) return <MintUnavailable onBack={onBack} />;

  return (
    <div className="app-frame screen-enter">
      <Header title="Create an asset" onBack={onBack} pill />
      <div className="app-content" data-testid="live-mint-menu">
        <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '0 2px 12px' }}>
          An asset is a token of your own on Evrmore, under a name nobody else can use. Making one destroys EVR for
          good.
        </p>
        <div className="stack">
          <button type="button" className="list-row" onClick={() => setMaking(true)} data-testid="live-mint-new">
            <span className="row-icon">
              <Plus size={17} />
            </span>
            <span className="row-main">
              <span className="row-title">New asset</span>
              <span className="row-desc">A name of your own, and how many to make. Destroys {NEW_ASSET_BURN}.</span>
            </span>
            <ChevronRight size={16} className="text-faint" />
          </button>
        </div>
      </div>
      <LiveNav />
    </div>
  );
}
