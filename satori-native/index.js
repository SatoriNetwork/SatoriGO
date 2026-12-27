// The section's JavaScript, as the APK carries it.
// The first two stay first, in this order: they set what the logic and its libraries read as they load, the engine's
// missing secure random (@noble looks for it once) and then localStorage.
import 'react-native-get-random-values';
import './src/platform/store';
import { AppRegistry } from 'react-native';

/* global require */ // Metro's
// The section on the screen. Its code, and the day's task's, is asked for when first started.
AppRegistry.registerComponent('SatoriNative', () => require('./src/shell/Root.js').default);
// The day's run (src/dailytask.js says what Kotlin passes and is told).
AppRegistry.registerHeadlessTask('SatoriDaily', () => require('./src/dailytask.js').dailyTask);
