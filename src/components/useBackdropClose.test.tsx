/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { Modal } from './Modal';

afterEach(cleanup);

const open = () => {
  const onClose = vi.fn();
  render(
    <Modal title="Pick" onClose={onClose} testId="box">
      <button type="button">USDC</button>
    </Modal>,
  );
  return { onClose, backdrop: screen.getByTestId('box').parentElement!, inside: screen.getByText('USDC') };
};

describe('a backdrop that closes its box', () => {
  it('closes on a tap that began and ended on it', () => {
    const { onClose, backdrop } = open();
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays open when the finger went down inside and the page moved under it', () => {
    // The phone's keyboard leaving lowers what sits on it: the release, and so
    // the click, lands on the backdrop although the press was on a row.
    const { onClose, backdrop, inside } = open();
    fireEvent.pointerDown(inside);
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
    // and the next tap outside closes it as ever
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('forgets a press that a scroll took, which has no click: the tap Back sends closes it', () => {
    const { onClose, backdrop, inside } = open();
    fireEvent.pointerDown(inside);
    fireEvent.pointerCancel(inside);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
