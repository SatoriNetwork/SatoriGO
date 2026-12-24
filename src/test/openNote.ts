import { noteOpener, type Note } from '../services/nostr/note';

/** What one note says, for the holder of `secretKey`. */
export const openNote = (note: Note, secretKey: Uint8Array): string | null => noteOpener(secretKey)(note);
