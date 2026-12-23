/** `unreachable`: no relay answered, so a change may or may not have landed. `refused`: every relay
 *  that answered said no. `too-large`: the note would be over what a relay takes, and was not made. */
export class NostrError extends Error {
  constructor(
    readonly kind: 'unreachable' | 'refused' | 'too-large',
    detail = '',
  ) {
    super(`nostr ${kind}${detail ? `: ${detail}` : ''}`);
    this.name = 'NostrError';
  }
}
