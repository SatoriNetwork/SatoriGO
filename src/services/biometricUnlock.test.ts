import { describe, expect, it } from 'vitest';
import { biometryLabel } from './biometricUnlock';
import type { BiometryKind } from '../platform/types';

describe('biometryLabel', () => {
  it('names every kind the phones answer with', () => {
    const kinds: BiometryKind[] = ['faceID', 'touchID', 'opticID', 'fingerprint', 'face', 'biometrics'];
    expect(kinds.map(biometryLabel)).toEqual(['Face ID', 'Touch ID', 'Optic ID', 'Fingerprint', 'Face unlock', 'Biometrics']);
  });
});
