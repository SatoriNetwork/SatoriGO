// Shows that a build with the switch on works: one screen, and one task run with no screen. Both ask a module of the
// app's own Kotlin for a line. It goes when the section's own screens and task are here.
import { useEffect, useState } from 'react';
import { NativeModules, Text, View } from 'react-native';

const engine = () => (globalThis.HermesInternal ? 'Hermes' : 'not Hermes');
const line = () => NativeModules.SatoriProof.line();

export function Proof() {
  const [said, setSaid] = useState('asking Kotlin');
  useEffect(() => {
    line().then(setSaid, (error) => setSaid(`Kotlin did not answer: ${error.message}`));
  }, []);
  return (
    <View style={{ flex: 1, padding: 24, backgroundColor: '#101418' }}>
      <Text style={{ color: '#ffffff', fontSize: 22 }}>React Native screen ({engine()})</Text>
      <Text style={{ color: '#ffffff', fontSize: 18, marginTop: 16 }}>{said}</Text>
    </View>
  );
}

export async function proofTask() {
  console.log(`SatoriProof: the task ran on ${engine()}; ${await line()}`);
}
