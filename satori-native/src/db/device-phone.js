// The phone's file for the device store (device.js): op-sqlite's own key and value store, satori-device.db in the app's
// files folder, never its cache. The app does not load it until it has op-sqlite: then this file is
// device-storage.android.js.
import { ANDROID_FILES_PATH, Storage } from '@op-engineering/op-sqlite';

export const openStorage = (name = 'satori-device.db') => new Storage({ name, location: ANDROID_FILES_PATH });
