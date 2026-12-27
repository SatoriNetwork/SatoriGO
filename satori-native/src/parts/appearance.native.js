// The phone's light and dark (React Native's Appearance).
import { Appearance } from 'react-native';

export const systemDark = () => Appearance.getColorScheme() === 'dark';
