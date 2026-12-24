/**
 * @vitest-environment jsdom
 *
 * Which of the coin and the assets, and how much of it: chips for a few, the drop-down for more.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { AmountFields } from './channelParts';

afterEach(cleanup);

function Form({ choices, first = '' }: { choices: string[]; first?: string }) {
  const [asset, setAsset] = useState(first);
  return <AmountFields ticker="EVR" choices={choices} asset={asset} onAsset={setAsset} text="" onText={() => {}} label="What to pay" hint="" />;
}

const SIX = ['', 'ALDER', 'ASPEN', 'BIRCH', 'CEDAR', 'ELM'];
const SEVEN = [...SIX, 'COMMUNITY.GARDEN.VOTING.TOKENS'];
const block = () => screen.getByTestId('live-channel-asset');
const list = () => screen.getByTestId('live-channel-asset-select') as HTMLSelectElement;
const pick = (name: string) => fireEvent.change(list(), { target: { value: name } });
/** What stands in the amount's field beside what is typed. */
const unit = () => screen.getByTestId('live-channel-amount').closest('.control')!.textContent;

describe('what there is to choose from', () => {
  it('six are chips, the coin among them', () => {
    render(<Form choices={SIX} />);
    expect(within(block()).getAllByRole('button').map((b) => b.textContent)).toEqual(['EVR', ...SIX.slice(1)]);
    expect(block().querySelector('select')).toBeNull();
    fireEvent.click(screen.getByTestId('live-channel-asset-ELM'));
    expect(unit()).toBe('ELM');
  });

  it('seven are one drop-down with the same names in the same order, under the same words', () => {
    render(<Form choices={SEVEN} />);
    expect(within(block()).queryAllByRole('button')).toEqual([]);
    expect([...list().options].map((o) => [o.value, o.textContent])).toEqual([['', 'EVR'], ...SEVEN.slice(1).map((name) => [name, name])]);
    expect(within(block()).getByRole('combobox', { name: 'What to pay' })).toBe(list());
    expect(block()).toHaveTextContent('What to pay');
    expect(list()).toHaveClass('live-picker');
  });

  it('what is picked in it is the asset, and the unit beside the amount', () => {
    render(<Form choices={SEVEN} />);
    expect([list().value, unit()]).toEqual(['', 'EVR']);
    pick('BIRCH');
    expect([list().value, unit()]).toEqual(['BIRCH', 'BIRCH']);
    pick('');
    expect([list().value, unit()]).toEqual(['', 'EVR']);
  });

  it('a chosen one that is no longer among them is still the one it shows, never another', () => {
    render(<Form choices={SEVEN} first="GONE" />);
    expect([list().value, unit()]).toEqual(['GONE', 'GONE']);
    expect(list().selectedOptions[0].disabled).toBe(true);
    pick('');
    expect([list().value, unit()]).toEqual(['', 'EVR']);
    expect([...list().options].map((o) => o.value)).toEqual(SEVEN);
  });
});
