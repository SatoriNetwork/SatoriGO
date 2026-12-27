// The section's JavaScript, as the APK carries it.
// store.js stays the first import: it sets what the copied files read as they load.
import './src/platform/store';
import { AppRegistry } from 'react-native';
import { Proof, proofTask } from './src/shell/proof';

AppRegistry.registerComponent('SatoriNative', () => Proof);
// Run by SatoriNativeJob, with no screen.
AppRegistry.registerHeadlessTask('SatoriProof', () => proofTask);
// The day's run (src/dailytask.js says what Kotlin passes and is told), its code asked for when the task first starts.
/* global require */ // Metro's
AppRegistry.registerHeadlessTask('SatoriDaily', () => require('./src/dailytask.js').dailyTask);
