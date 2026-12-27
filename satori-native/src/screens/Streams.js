// The Streams page (the site's ui/streams.js streamsTab): four folds, all shut.
import { View } from 'react-native';
import { Section } from '../shell/frame.js';
import { ContractStreams } from './ContractStreams.js';
import { NetworkStreams } from './NetworkStreams.js';
import { PredictionStreams } from './PredictionStreams.js';
import { PublishedStreams } from './PublishedStreams.js';

export default function Streams({ a }) {
  return (
    <View testID="streams-tab">
      <Section id="contract"><ContractStreams a={a} /></Section>
      <Section id="network"><NetworkStreams a={a} /></Section>
      <Section id="published"><PublishedStreams a={a} /></Section>
      <Section id="records"><PredictionStreams a={a} /></Section>
    </View>
  );
}
