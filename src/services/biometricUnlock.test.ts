import { describe, expect, it } from 'vitest';
import { biometryInWords, biometryLabel } from './biometricUnlock';
import type { BiometryKind } from '../platform/types';

describe('biometryLabel', () => {
  it('names every kind the phones answer with', () => {
    const kinds: BiometryKind[] = ['faceID', 'touchID', 'opticID', 'fingerprint', 'face', 'biometrics'];
    expect(kinds.map(biometryLabel)).toEqual(['Face ID', 'Touch ID', 'Optic ID', 'Fingerprint', 'Face unlock', 'Biometrics']);
  });
});

describe('biometryInWords', () => {
  it('says in a sentence what each kind reads', () => {
    const kinds = ['faceID', 'touchID', 'opticID', 'fingerprint', 'face', 'biometrics'] as const;
    expect(kinds.map(biometryInWords)).toEqual([
      'Face ID',
      'Touch ID',
      'Optic ID',
      'your fingerprint',
      'your face',
      'your fingerprint or face',
    ]);
  });
});
