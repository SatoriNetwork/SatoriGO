/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Segmented } from './Segmented';

afterEach(cleanup);

describe('the wrapping grid', () => {
  // The stylesheet shortens a long label through `.seg-wrap button > :last-child`, which no bare text is: a long
  // asset name then stood out of its cell and made the screen wider than the phone.
  it('holds each label in an element of its own, the last in its button', () => {
    const long = 'SATORI/COMMUNITY_TREASURY_2026';
    render(<Segmented wrap options={[{ value: 'a', label: long, icon: <i /> }, { value: 'b', label: 'EVR' }]} value="b" onChange={() => {}} />);
    expect(screen.getAllByRole('button').map((b) => b.lastElementChild?.textContent)).toEqual([long, 'EVR']);
  });
});
