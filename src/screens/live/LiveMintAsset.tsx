// The tool "Create an asset": its menu, with the way to a new asset and to the
// page of each one the wallet may change. Each form is a component of its own, so
// that one which was left is gone, with whatever answers it late. A shared wallet
// uses the same menu and forms, opened on its page (group/LiveGroupPayments.tsx).

import { useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import { TokenIcon } from '../../components/BrandLogo';
import { displaySymbol } from '../../services/displaySymbol';
import { useGroupPayments } from '../../store/groupPayments';
import { useLiveStore } from '../../store/liveStore';
import { usePayingGroup } from './group/useAssetDraft';
import { LiveNav } from './LiveNav';
import type { ChainToolProps } from './chainTools';
import { LiveNewAsset, MintUnavailable, NEW_ASSET_BURN } from './LiveNewAsset';
import { LiveOwnedAsset } from './LiveOwnedAsset';
import { mintChain } from './mintAsset';
import { Header } from './pageParts';

export function LiveMintAsset({ onBack, forGroup }: ChainToolProps & {
  /** A shared wallet makes it, the one whose payments are open (store/groupPayments.ts), not the wallet itself. */
  forGroup?: boolean;
}) {
  const [making, setMaking] = useState(false);
  // The asset whose page is open, and the wallet and network it was opened on: on another it is not shown.
  const [opened, setOpened] = useState<{ name: string; on: string } | null>(null);
  const walletId = useLiveStore((s) => s.activeWalletId);
  const own = useLiveStore((s) => s.assets);
  const holds = useGroupPayments((s) => s.holds);
  const payer = usePayingGroup();
  // A shared wallet's are what IT holds, never the wallet's own.
  const assets = forGroup ? Object.entries(holds?.assets ?? {}).map(([name, amountBase]) => ({ name, amountBase })) : own;
  const here = `${walletId} ${mintChain()}`;

  if (making) return <LiveNewAsset forGroup={forGroup} onBack={() => setMaking(false)} onDone={onBack} />;
  // The open page does not hang on what is held: a read that came without the token would take with it what the
  // page is telling of a send.
  if (opened?.on === here) {
    return <LiveOwnedAsset name={opened.name} forGroup={forGroup} onBack={() => setOpened(null)} onDone={onBack} />;
  }
  if (mintChain() === null) return <MintUnavailable onBack={onBack} />;

  // Whoever holds ABC! may change ABC. One hidden from the wallet's list is here all the same.
  const yours = assets
    .filter((asset) => asset.name.endsWith('!') && asset.amountBase > 0n)
    .map((asset) => asset.name.slice(0, -1))
    .sort((a, b) => a.localeCompare(b));

  return (
    <div className="app-frame screen-enter">
      <Header title="Create an asset" onBack={onBack} pill />
      <div className="app-content" data-testid="live-mint-menu">
        <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '0 2px 12px' }}>
          {forGroup
            ? `An asset is a token on Evrmore, under a name nobody else can use. ${payer} makes it and pays: making one destroys its EVR for good.`
            : 'An asset is a token of your own on Evrmore, under a name nobody else can use. Making one destroys EVR for good.'}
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
        {yours.length > 0 && (
          <>
            <div className="section-label">Yours to change</div>
            <div className="stack">
              {yours.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="list-row"
                  onClick={() => setOpened({ name, on: here })}
                  data-testid={`live-mint-yours-${name}`}
                >
                  <TokenIcon assetId={name} size={34} />
                  <span className="row-main">
                    {/* A long name takes a second line: it is told apart by its end. */}
                    <span className="row-title" style={{ overflowWrap: 'anywhere' }}>{displaySymbol(name)}</span>
                  </span>
                  <ChevronRight size={16} className="text-faint" />
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      <LiveNav />
    </div>
  );
}
