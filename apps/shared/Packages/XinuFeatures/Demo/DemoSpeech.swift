#if DEBUG
  import XinuFeatures
  import XinuSpeech
  import XinuSpeechTesting

  extension Demo {
    /// A microphone that hears `words` in every turn, and a voice that says nothing. No test reaches the real ones.
    public func gear(hearing words: String?) -> TalkGear? {
      guard let words else { return nil }
      let (output, audio) = (FakeSpeechOutput(), FakeAudio())
      return TalkGear(
        input: FakeSpeechInput([TranscriptUpdate(stable: words, tentative: "")]), output: output,
        voices: output, audio: audio, microphone: audio, calls: FakeCallSound(),
        openSettings: {},
        live: LiveGear(
          input: FakeSpeechInput([TranscriptUpdate(stable: words, tentative: "")]), output: output))
    }
  }
#endif
