// Hermes keeps the phone's time zone as it first read it, and leaves it to the app to say it changed; React Native
// does not. Its call for that is only C++'s. Called on the JavaScript thread (SatoriReact.rezone).
#include <jni.h>
#include <jsi/hermes-interfaces.h>
#include <jsi/jsi.h>

extern "C" JNIEXPORT jboolean JNICALL
Java_com_satori_wallet_satorinative_SatoriReact_resetTimezone(JNIEnv*, jobject, jlong runtime) {
  auto* hermes = facebook::jsi::castInterface<facebook::hermes::IHermes>(reinterpret_cast<facebook::jsi::Runtime*>(runtime));
  if (hermes == nullptr) return false;
  hermes->resetTimezoneCache();
  return true;
}
