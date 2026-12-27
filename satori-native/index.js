// The section's JavaScript, as the APK carries it.
// Whatever has to run before all else (src/platform/store.js, when it is here) is the first import.
import { AppRegistry } from 'react-native';
import { Proof, proofTask } from './src/shell/proof';

AppRegistry.registerComponent('SatoriNative', () => Proof);
// Run by SatoriNativeJob, with no screen.
AppRegistry.registerHeadlessTask('SatoriProof', () => proofTask);
