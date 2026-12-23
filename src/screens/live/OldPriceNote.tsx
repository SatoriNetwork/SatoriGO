import { Clock } from 'lucide-react';

import { oldPriceLine } from '../../services/priceAge';

/** Said once on a screen whose money figures rest on an old price
 *  (services/priceAge): one `asOf` for each priced figure it shows. */
export function OldPriceNote({ asOfs }: { asOfs: ReadonlyArray<number | undefined> }) {
  const line = oldPriceLine(asOfs);
  if (!line) return null;
  return (
    <div className="old-price-note" data-testid="live-old-price">
      <Clock size={12} aria-hidden="true" />
      {line}
    </div>
  );
}
