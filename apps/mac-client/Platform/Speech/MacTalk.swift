import AppKit
import XinuFeatures
import XinuSpeechSystem

extension TalkGear {
  @MainActor private static let room = SoundRoom()
  /// The analyser, the voices and the sound of this Mac. There is one of each for the whole app.
  @MainActor static let mac = TalkGear(
    input: SystemSpeechInput(), output: SystemSpeechOutput(), voices: InstalledVoices(),
    audio: MacAudio(), microphone: SystemMicrophone(),
    openSettings: {
      let page = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
      if let settings = URL(string: page) { NSWorkspace.shared.open(settings) }
    },
    live: LiveGear(input: SystemSpeechInput(in: room), output: room))
}
