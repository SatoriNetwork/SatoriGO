// The picture build's entry, in place of the app's: React Native registers the picture screen and nothing else.
import '../platform/globals';
import { AppRegistry } from 'react-native';
import { Picture } from './picture.js';

AppRegistry.registerComponent('SatoriPicture', () => Picture);
