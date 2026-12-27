// The phone's light and dark (React Native's Appearance).
import { Appearance } from 'react-native';

export const systemDark = () => Appearance.getColorScheme() === 'dark';
/** 'light', 'dark' or 'unspecified' (the phone's own), for the app only. */
export const setColorScheme = (scheme) => Appearance.setColorScheme(scheme);
