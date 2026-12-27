// The Satori Service page (the site's ui/pages.js serviceTab): everything that is off-chain scoring only.
import { View } from 'react-native';
import { networkChecks } from '../parts/contractflow.js';
import { Card } from '../parts/kit.js';
import { IdRow } from '../parts/parts.js';
import { useAppState } from '../parts/state.js';
import { T } from '../parts/text.js';
import { Section } from '../shell/frame.js';
import { PageStatus } from './PageStatus.js';
import { CentralCard, PoolCard, RewardCard, ServicePredictionsCard, WorkerPoolCard } from './ServiceCards.js';
import { ServiceStreams } from './ServiceStreams.js';

export default function Service({ a }) {
  const s = useAppState();
  return (
    <View testID="service-tab">
      <PageStatus testID="service-status" title="Satori Service" checks={networkChecks(s.central, Date.now() / 1000)} />
      <ServicePredictionsCard a={a} />
      <Section id="streams"><ServiceStreams a={a} /></Section>
      <Section id="reward"><RewardCard a={a} /></Section>
      <Section id="pool"><PoolCard a={a} /></Section>
      <Section id="worker"><WorkerPoolCard a={a} /></Section>
      <Section id="alias">
        <Card title="Alias" testID="service-alias-card">
          <IdRow kind="Alias" test="service-alias" value={s.serviceAlias} a={a} />
          <T muted small>This app&apos;s own alias.</T>
        </Card>
      </Section>
      <Section id="central"><CentralCard a={a} /></Section>
    </View>
  );
}
