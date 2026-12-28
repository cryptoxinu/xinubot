import SwiftUI
import XinuSpeech

/// What a device has for listening and speaking. Each app hands over its own, and without one there is no button.
public struct TalkGear: Sendable {
  public let input: any SpeechInput
  public let output: any SpeechOutput
  public let voices: any SystemVoices
  public let audio: any AudioSessionController
  public let microphone: any Microphone
  /// The sound of a call that a bot is in. Without it the owner reads along, and their telephone is rung.
  public let calls: (any CallSound)?
  /// Where the owner allows the microphone after a no.
  public let openSettings: @MainActor @Sendable () -> Void

  public init(
    input: any SpeechInput, output: any SpeechOutput, voices: any SystemVoices,
    audio: any AudioSessionController, microphone: any Microphone, calls: (any CallSound)? = nil,
    openSettings: @escaping @MainActor @Sendable () -> Void
  ) {
    self.input = input
    self.output = output
    self.voices = voices
    self.audio = audio
    self.microphone = microphone
    self.calls = calls
    self.openSettings = openSettings
  }
}

/// The part of it that a call needs.
struct CallGear: Sendable {
  let sound: any CallSound
  let audio: any AudioSessionController
  let microphone: any Microphone
  let openSettings: @MainActor @Sendable () -> Void
}

extension TalkGear {
  var call: CallGear? {
    calls.map {
      CallGear(sound: $0, audio: audio, microphone: microphone, openSettings: openSettings)
    }
  }
}

extension EnvironmentValues {
  @Entry public var talkGear: TalkGear?
  /// The voice of the app, for the field of the talk that it listens for.
  @Entry var voice: Voice?
}
