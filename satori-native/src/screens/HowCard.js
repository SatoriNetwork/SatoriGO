// Home's "How Satori Works" card (the site's ui/how.js): folded like Activity; open, "What is Satori?" first, then five
// pictures, each with the owner's sentence, and the way to the whole picture.
import { Linking, View } from 'react-native';
import { Picture } from '../parts/draw.js';
import { Button, Fold } from '../parts/kit.js';
import { Heading, T } from '../parts/text.js';
import { HEADING_FONT } from '../shell/frame.js';

/** The whole picture, in its own site. */
export const EXPLAIN_URL = 'https://explain.satorinet.io';

const Big = ({ children }) => <T center style={{ fontSize: 17.6, fontWeight: '500', marginBottom: 8 }}>{children}</T>;
const Said = ({ children }) => <T center style={{ marginTop: 4, marginBottom: 14 }}>{children}</T>;

export function HowCard() {
  return (
    <Fold kind="tile" summary="How Satori Works" testID="how">
      <View testID="how-body">
        <Heading level={3} style={{ ...HEADING_FONT, textAlign: 'center', fontSize: 27, lineHeight: 34, marginVertical: 10 }}>What is Satori?</Heading>
        <Big>A network of AI agents incentivized to predict the future for all humanity.</Big>
        <Picture name="app" label="Data streams flow into the phone; predictions flow out of it" />
        <Said>This app listens to real world datastreams, makes unique models and broadcasts predictions of them.</Said>
        <Picture name="network" label="A network of phones running the app, each listening to the others' predictions" />
        <Said>Predictions are shared on the Satori Network, forming an open and coherent image of the world's future.</Said>
        <Picture name="contract" label="Phones send predictions to the Satori smart contract, which scores them and pays rewards back" />
        <Said>Accurate predictions earn rewards.</Said>
        <Picture name="sharing" label="One person shares the app with another" />
        <Said>Sharing this app with others grows the network and provides more rewards.</Said>
        <Picture name="daily" label="Open the app on your phone, or make predictions in the game" />
        <Big>Just open the app every day to predict automatically, or make predictions in the game.</Big>
        <View style={{ alignItems: 'center', marginVertical: 6 }}>
          <Button testID="how-more" label="Go on… ↗" role="link" onPress={() => Linking.openURL(EXPLAIN_URL)} style={{ borderRadius: 99, paddingHorizontal: 20 }}>
            <T style={{ fontWeight: '600' }}>Go on… ↗</T>
          </Button>
        </View>
      </View>
    </Fold>
  );
}
