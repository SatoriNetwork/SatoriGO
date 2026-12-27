// The phone's clipboard: one method on the section's own Kotlin module, no package. Only this file knows its name. As the
// browser's navigator.clipboard.writeText, it rejects when the text was not put there.
import { NativeModules } from 'react-native';

export const writeText = async (text) => NativeModules.SatoriFrame.copy(text);
