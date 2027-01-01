import XinuFeatures
import XinuSpeechSystem

extension TalkGear {
  @MainActor private static let room = SoundRoom()
  /// The analyser, the voices and the sound of this Mac. There is one of each for the whole app.
  @MainActor private static let sound = MacAudio()
  @MainActor static let mac = TalkGear(
    input: SystemSpeechInput(), output: SystemSpeechOutput(), voices: InstalledVoices(),
    audio: sound, microphone: SystemMicrophone(), calls: SystemCallSound(sound),
    openSettings: { MacSettings.openMicrophone() },
    live: LiveGear(input: SystemSpeechInput(in: room), output: room))
}
