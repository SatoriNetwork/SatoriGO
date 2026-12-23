// Chain picker for wallet create/import: a simple Evrmore/Ravencoin/Bitcoin
// Gold/Litecoin/WojakCoin/Bitcoin/Dogecoin selector, reusing the existing `Segmented`
// toggle pattern (same one used for the theme picker in Settings). The form that
// shows it says where it starts. Scope decision for this phase: ONE
// chain per wallet entry, no "both" option (an EVM choice is one exception in
// letter only: it is still ONE row, because it is one account for every EVM
// chain, see the EVM engine design notes §1).
//
// Kept dependency-free of the live store/service (no store import) so it can be
// unit-tested in isolation as a plain controlled component; TokenIcon only
// depends on the (separate) branding store, already used the same way by every
// other Live screen. The EVM rows are opt-in data (the `evmChains` prop, empty
// or omitted in a build without the EVM engine), not a store read, so this stays
// exactly as store-free as before.

import { useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Info } from 'lucide-react';
import type { SegmentedOption } from '../../components/Segmented';
import { TokenIcon } from '../../components/BrandLogo';
import type { LiveNetworkId } from '../../services/chain/liveWallet';
// chainParams is a pure data module (it imports nothing), so reading the display
// names from it keeps this component free of the store/service while removing the
// duplicated name list that drifted when a chain was renamed.
import {
  EVRMORE_MAINNET,
  RAVENCOIN_MAINNET,
  BITCOINGOLD_MAINNET,
  LITECOIN_MAINNET,
  WOJAKCOIN_MAINNET,
  BITCOIN_MAINNET,
  DOGECOIN_MAINNET,
  NEOXA_MAINNET,
  XFER_MAINNET,
  BITCOIN_BLAKE2B_MAINNET,
  BLOCKZERO_MAINNET,
} from '../../services/chain/chainParams';
// evmChains is plain data + string helpers (no store import, no service import),
// so pulling EvmChainTarget/isEvmChainTarget/evmChainTarget from it keeps this
// component exactly as store-free as before while it learns to widen its value
// type to cover an EVM chain.
import { evmChainTarget, isEvmChainTarget, type EvmChainInfo, type EvmChainTarget } from '../../store/evmChains';
// Same for moneroChains: plain data and one string helper, no store import.
import { MONERO_TARGET, type MoneroChainInfo, type MoneroChainTarget } from '../../store/moneroChains';
// Zcash and Bittensor: plain-data rows that exist in every build (no flag,
// their design notes §13), so the switcher always lists them.
import { ZCASH_CHAIN, ZCASH_TARGET, type ZcashChainTarget } from '../../store/zcashChain';
import { TAO_CHAIN, TAO_TARGET, type TaoChainTarget } from '../../store/taoChain';
import { NEB_CHAIN, NEB_TARGET, type NebChainTarget } from '../../store/nebChain';

/** One UTXO chain per wallet entry (scope decision for this phase: no "both"
 *  option). 'mainnet' is the legacy LiveNetworkId for Evrmore mainnet. */
export type UtxoChainChoice = Extract<
  LiveNetworkId,
  | 'mainnet'
  | 'ravencoin-mainnet'
  | 'bitcoingold-mainnet'
  | 'litecoin-mainnet'
  | 'wojakcoin-mainnet'
  | 'bitcoin-mainnet'
  | 'dogecoin-mainnet'
  | 'neoxa-mainnet'
  | 'bitcoinblake2b-mainnet'
  | 'xfer-mainnet'
  | 'blockzero-mainnet'
>;

/** A pickable chain: any UTXO chain above, OR the `evm:<key>` target of an EVM
 *  chain this build carries. An EVM choice is ONE account that spans every EVM
 *  chain (see the EVM engine design notes §1), so it is a single extra row here,
 *  not one row per EVM chain the way UTXO chains are. Monero is deliberately
 *  NOT pickable: "Add Monero" is a sibling action on an existing seed wallet,
 *  never a first-run choice (the Monero engine design notes §10). */
export type ChainChoice = UtxoChainChoice | EvmChainTarget;

/** What the create and import forms can pick: a ChainChoice, or NEB, which is
 *  made from a recovery phrase or from its own 64-hex key like any other row
 *  but is a family of its own (never a UTXO id: do not hand it to networkFor). */
export type PickerChainId = ChainChoice | NebChainTarget;

/** Every chain id the header SWITCHER can list: the pickable ones plus the
 *  Monero, Zcash and Bittensor targets, which are switched to or added there
 *  (sibling actions on a seed wallet) but never created from scratch. */
export type SwitcherChainId = ChainChoice | MoneroChainTarget | ZcashChainTarget | TaoChainTarget | NebChainTarget;

/** The engine-family targets the switcher lists that are NOT UTXO ids: a
 *  caller must never feed one of these to networkFor(). */
export function isEngineChainTarget(id: string): id is MoneroChainTarget | ZcashChainTarget | TaoChainTarget | NebChainTarget {
  return id === MONERO_TARGET || id === ZCASH_TARGET || id === TAO_TARGET || id === NEB_TARGET;
}

// The picker VALUE is the LiveNetworkId, which is not always the params' chainId:
// Evrmore's is the legacy bare 'mainnet' (kept so existing installs keep working),
// so the value is stated explicitly per row and only the name/ticker come from the
// chain params. Deriving the value too would silently send 'evrmore-mainnet' here.
// THE ORDER IS DELIBERATE (2026-08-14; Dogecoin slotted third
// 2026-08-15) and is the display order everywhere the chain list appears: the
// header switcher reads this same array. It is NOT alphabetical and NOT the
// order chains were added, so do not "tidy" it.
/** value -> canonical chainId, built from the same table as CHAIN_OPTIONS so the
 *  two cannot disagree. */
export const CHAIN_OPTIONS_BY_VALUE: Record<UtxoChainChoice, string> = {
  mainnet: EVRMORE_MAINNET.chainId,
  'ravencoin-mainnet': RAVENCOIN_MAINNET.chainId,
  'bitcoingold-mainnet': BITCOINGOLD_MAINNET.chainId,
  'litecoin-mainnet': LITECOIN_MAINNET.chainId,
  'wojakcoin-mainnet': WOJAKCOIN_MAINNET.chainId,
  'bitcoin-mainnet': BITCOIN_MAINNET.chainId,
  'dogecoin-mainnet': DOGECOIN_MAINNET.chainId,
  'neoxa-mainnet': NEOXA_MAINNET.chainId,
  'bitcoinblake2b-mainnet': BITCOIN_BLAKE2B_MAINNET.chainId,
  'xfer-mainnet': XFER_MAINNET.chainId,
  'blockzero-mainnet': BLOCKZERO_MAINNET.chainId,
};

/** UTXO chain rows only, kept exported as before for callers that only ever
 *  meant the UTXO list (PICKABLE_NETWORKS, the WIF version-byte check). Use
 *  `chainOptionsFor` for the full picker/switcher row list. */
export const CHAIN_OPTIONS: SegmentedOption<UtxoChainChoice>[] = (
  [
    ['bitcoin-mainnet', BITCOIN_MAINNET],
    ['litecoin-mainnet', LITECOIN_MAINNET],
    ['dogecoin-mainnet', DOGECOIN_MAINNET],
    ['mainnet', EVRMORE_MAINNET],
    ['ravencoin-mainnet', RAVENCOIN_MAINNET],
    ['bitcoingold-mainnet', BITCOINGOLD_MAINNET],
    ['wojakcoin-mainnet', WOJAKCOIN_MAINNET],
    // Neoxa is APPENDED, deliberately: the order above is fixed on purpose and moving
    // an existing chain to make room would change what every user sees. Its
    // final position is open, like every other row here.
    ['neoxa-mainnet', NEOXA_MAINNET],
    // Bitcoin BLAKE2b is appended for the same reason (2026-09-07).
    ['bitcoinblake2b-mainnet', BITCOIN_BLAKE2B_MAINNET],
    // X Coin is appended for the same reason (2026-11-13).
    ['xfer-mainnet', XFER_MAINNET],
    // Block Zero is appended for the same reason (2026-12-18).
    ['blockzero-mainnet', BLOCKZERO_MAINNET],
  ] as const
).map(([value, net]) => ({
  value,
  label: net.displayName,
  icon: <TokenIcon assetId={net.ticker} size={14} />,
}));

/** The UTXO rows, plus one row per EVM chain this build carries (value
 *  `evm:<key>`, appended after the UTXO rows so the existing display order is
 *  untouched). `evmChains` is normally `s.evm.chains` from the store; omitted
 *  or empty (a build without the EVM engine) yields the UTXO-only list, byte
 *  for byte what CHAIN_OPTIONS already was. */
export function chainOptionsFor(evmChains?: readonly EvmChainInfo[]): SegmentedOption<ChainChoice>[] {
  const evmOptions: SegmentedOption<ChainChoice>[] = (evmChains ?? []).map((c) => ({
    value: evmChainTarget(c.key),
    label: c.displayName,
    // The NETWORK mark for an EVM chain (Base's own, not its coin's: several
    // EVM chains share ETH as the native coin).
    icon: <TokenIcon assetId={`evm:${c.key}`} size={14} />,
  }));
  return [...CHAIN_OPTIONS, ...evmOptions];
}

/** The switcher's row list: every pickable chain, plus the Monero row when
 *  `moneroChain` is given (the switcher passes `s.monero.chain`, null in a
 *  build without --monero), then the Zcash and Bittensor rows (every build),
 *  appended last so the order above stays. */
export function switcherChainOptionsFor(
  evmChains?: readonly EvmChainInfo[],
  moneroChain?: MoneroChainInfo | null,
): SegmentedOption<SwitcherChainId>[] {
  const moneroOptions: SegmentedOption<SwitcherChainId>[] = moneroChain
    ? [{ value: MONERO_TARGET, label: moneroChain.displayName, icon: <TokenIcon assetId={moneroChain.nativeTicker} size={14} /> }]
    : [];
  const engineOptions: SegmentedOption<SwitcherChainId>[] = [
    { value: ZCASH_TARGET, label: ZCASH_CHAIN.displayName, icon: <TokenIcon assetId={ZCASH_CHAIN.nativeTicker} size={14} /> },
    { value: TAO_TARGET, label: TAO_CHAIN.displayName, icon: <TokenIcon assetId={TAO_CHAIN.nativeTicker} size={14} /> },
    { value: NEB_TARGET, label: NEB_CHAIN.displayName, icon: <TokenIcon assetId={NEB_CHAIN.nativeTicker} size={14} /> },
  ];
  return [...chainOptionsFor(evmChains), ...moneroOptions, ...engineOptions];
}

/** Canonical chainId for a UTXO picker value. Evrmore's value is the legacy
 *  bare 'mainnet', so the two are not interchangeable and hiding must compare
 *  the canonical form. */
function chainIdOf(value: UtxoChainChoice): string {
  return CHAIN_OPTIONS_BY_VALUE[value];
}

/** From this many chains on, the open list gets a filter over it. */
const LONG_LIST = 6;

export interface ChainPickerProps {
  /** Chains hidden in expert Settings: canonical UTXO chainIds, `evm:<key>`
   *  targets and the NEB target. Passed in rather than read from the store so
   *  this component stays store-free and unit-testable on its own. A hidden
   *  chain cannot be picked for a new wallet. */
  hidden?: readonly string[];
  /** The EVM chains this build carries (empty/omitted without the EVM engine),
   *  normally `s.evm.chains` from the store. Adds one row per chain, after the
   *  UTXO rows. */
  evmChains?: readonly EvmChainInfo[];
  value: PickerChainId;
  onChange(v: PickerChainId): void;
  testIdPrefix: string;
  /** Adjusts the privacy-note wording for what's actually being reused. */
  secretKind: 'phrase' | 'key';
}

/** The picker's rows: the UTXO rows, the EVM rows, then NEB. */
export function pickerChainOptionsFor(evmChains?: readonly EvmChainInfo[]): SegmentedOption<PickerChainId>[] {
  return [
    ...chainOptionsFor(evmChains),
    { value: NEB_TARGET, label: NEB_CHAIN.displayName, icon: <TokenIcon assetId={NEB_CHAIN.nativeTicker} size={14} /> },
  ];
}

/** Network picker shown at wallet create AND import (seed + private key): a
 *  new wallet starts on Base (on Evrmore where there is no Base row), and on
 *  the two import forms Evrmore is preselected.
 *
 *  SHAPE (since 1.9.0): ONE line showing the chosen network, which
 *  opens a single-column list under it (with a filter once the list is long).
 *  It replaced a grid of every chain that had grown into a large square block
 *  in the middle of the form. The list opens IN the form, not over it, so it
 *  needs no layer of its own. Every option stays a button in the page while
 *  the list is closed (`hidden`), with the same test ids as before.
 *
 *  Selecting Ravencoin surfaces a short privacy note, because the two chains
 *  share key derivation (same seed/key -> same address on both, modulo the
 *  version byte) -- a fact the user should know before they treat the chains
 *  as unrelated for privacy purposes. No other pair here shares an address:
 *  the note is driven by the value, and chainsShareDerivation() in
 *  chainParams.ts is where that fact is computed from the params. Neoxa is a
 *  Ravencoin FORK with a coin type of its own (1668), so it gets no note. */
export function ChainPicker({
  hidden,
  evmChains,
  value,
  onChange,
  testIdPrefix,
  secretKind,
}: ChainPickerProps) {
  const allOptions = pickerChainOptionsFor(evmChains);
  // The selected chain always stays listed: hiding the option the form is
  // currently set to would leave a picker with nothing selected.
  const options = hidden?.length
    ? allOptions.filter(
        (o) =>
          o.value === value ||
          (isEvmChainTarget(o.value) || o.value === NEB_TARGET
            ? !hidden.includes(o.value)
            : !hidden.includes(chainIdOf(o.value as UtxoChainChoice))),
      )
    : allOptions;
  const selected = options.find((o) => o.value === value) ?? options[0];
  const long = options.length > LONG_LIST;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  // A filter only narrows the list, and never hides the selected row.
  const shown = long && q ? options.filter((o) => o.value === value || o.label.toLowerCase().includes(q)) : options;
  const boxRef = useRef<HTMLDivElement>(null);
  // Bring the selected chain into the list's view when it opens, without
  // moving the page.
  useLayoutEffect(() => {
    if (!open) return;
    const box = boxRef.current;
    const sel = box?.querySelector<HTMLElement>('button[aria-pressed="true"]');
    if (!box || !sel) return;
    const top = sel.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top + sel.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = Math.max(0, top - sel.offsetHeight);
    }
  }, [open, value]);
  const pick = (v: PickerChainId) => {
    onChange(v);
    setOpen(false);
    setQuery('');
  };
  return (
    <div className="field" style={{ marginBottom: 13 }}>
      <label>Network</label>
      <button
        type="button"
        className="chain-select"
        aria-expanded={open}
        aria-haspopup="listbox"
        data-testid={`toggle-${testIdPrefix}`}
        data-value={value}
        onClick={() => setOpen((o) => !o)}
      >
        {selected?.icon}
        <span className="chain-select-name">{selected?.label}</span>
        <ChevronDown size={15} className="chain-select-chev" />
      </button>
      <div className="chain-select-menu" hidden={!open}>
        {long && (
          <input
            type="text"
            className="chain-pick-filter"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search network"
            aria-label="Search networks"
            data-testid={`filter-${testIdPrefix}`}
            autoComplete="off"
            spellCheck={false}
          />
        )}
        <div ref={boxRef} className="chain-select-list" role="group">
          {shown.map((o) => (
            <button
              key={o.value}
              type="button"
              aria-pressed={o.value === value}
              data-testid={`${testIdPrefix}-${o.value}`}
              onClick={() => pick(o.value)}
            >
              {o.icon}
              <span className="chain-select-name">{o.label}</span>
              {o.value === value && <Check size={14} className="chain-select-check" />}
            </button>
          ))}
        </div>
      </div>
      {value === 'ravencoin-mainnet' && (
        <div
          className="banner info"
          data-testid={`${testIdPrefix}-privacy-note`}
          style={{ marginTop: 8, alignItems: 'flex-start' }}
        >
          <Info size={14} />
          <span>
            {secretKind === 'key'
              ? "Evrmore and Ravencoin share the same key derivation. This private key already has a matching address on the other chain: revealing your R address also reveals the matching E address (they share the same key). You can add the other chain later by importing the same private key again and picking the other network."
              : 'Evrmore and Ravencoin share the same key derivation. The same recovery phrase gives one wallet on each chain, and revealing your R address also reveals the matching E address (they share the same key). You can add the other chain later by importing the same phrase again and picking the other network.'}
          </span>
        </div>
      )}
      {isEvmChainTarget(value) && (
        <div
          className="banner info"
          data-testid={`${testIdPrefix}-evm-note`}
          style={{ marginTop: 8, alignItems: 'flex-start' }}
        >
          <Info size={14} />
          <span>
            {"This wallet's one address works on Base, Ethereum and networks like them. You can switch later with the same "}
            {secretKind === 'key' ? 'private key.' : 'recovery phrase.'}
          </span>
        </div>
      )}
      {value === NEB_TARGET && (
        <div
          className="banner info"
          data-testid={`${testIdPrefix}-neb-note`}
          style={{ marginTop: 8, alignItems: 'flex-start' }}
        >
          <Info size={14} />
          <span>
            {secretKind === 'key'
              ? 'A NEB secret key is 64 hexadecimal characters, the form the NEB project\'s own wallet exports. It gives one NEB address.'
              : 'NEB is a new network. Its address is derived from the recovery phrase by Satori GO. The NEB project\'s own wallet does not use recovery phrases: to open this address there, export its secret key from Settings.'}
          </span>
        </div>
      )}
    </div>
  );
}
