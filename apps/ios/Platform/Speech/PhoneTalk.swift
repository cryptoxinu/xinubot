import UIKit
import XinuFeatures
import XinuSpeechSystem

extension TalkGear {
  @MainActor private static let room = SoundRoom()
  /// The analyser, the voices and the sound of this phone. There is one of each for the whole app.
  @MainActor private static let sound = PhoneAudio()
  @MainActor static let phone = TalkGear(
    input: SystemSpeechInput(), output: SystemSpeechOutput(), voices: InstalledVoices(),
    audio: sound, microphone: SystemMicrophone(), calls: SystemCallSound(sound),
    openSettings: {
      guard let settings = URL(string: UIApplication.openSettingsURLString) else { return }
      UIApplication.shared.open(settings)
    },
    live: LiveGear(input: SystemSpeechInput(in: room), output: room) {
      UIApplication.shared.isIdleTimerDisabled = $0
    })
}
