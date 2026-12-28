import AppKit
import XinuFeatures
import XinuSpeechSystem

extension TalkGear {
  /// The analyser, the voices and the sound of this Mac. There is one of each for the whole app.
  @MainActor private static let sound = MacAudio()
  @MainActor static let mac = TalkGear(
    input: SystemSpeechInput(), output: SystemSpeechOutput(), voices: InstalledVoices(),
    audio: sound, microphone: SystemMicrophone(), calls: SystemCallSound(sound),
    openSettings: {
      let page = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
      if let settings = URL(string: page) { NSWorkspace.shared.open(settings) }
    })
}
