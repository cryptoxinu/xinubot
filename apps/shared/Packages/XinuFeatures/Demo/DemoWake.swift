#if DEBUG
  import Foundation
  import XinuFeatures
  import XinuSpeech
  import XinuSpeechTesting

  extension Demo {
    /// A Mac that could hear a name, in a room where nobody speaks.
    @MainActor public func wake() -> WakeDesk {
      let desk = WakeDesk(
        gear: WakeGear(
          source: FakeMeetingSource(), writer: FakeNameWriter(), reader: FakeCallReader(),
          microphone: FakeAudio(), openSettings: {}),
        options: WakeOptions(defaults: nil))
      desk.know([WakeName(bot: "mara", name: "Mara"), WakeName(bot: "atlas", name: "Atlas")])
      desk.start()
      return desk
    }
  }
#endif
