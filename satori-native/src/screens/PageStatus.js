// A page's "how it is going" card (the site's ui/pages.js status): the checks Home's chip has, in words only: the fixes are
// on Home.
import { Card, Checks } from '../parts/kit.js';

export const PageStatus = ({ title, checks, testID }) => (checks.length ? (
  <Card title={title} testID={testID}>
    <Checks testID="page-checks" itemTestID="page-check" items={checks.map(({ fix: _, ...c }) => c)} />
  </Card>
) : null);
