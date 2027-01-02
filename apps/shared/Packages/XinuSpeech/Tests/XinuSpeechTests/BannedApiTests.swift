import Foundation
import Testing

/// Sound stays in memory and on the device. The sources of both apps are read for whatever could change that.
@Suite struct BannedApiTests {
  private static let apps: URL = {
    var root = URL(filePath: #filePath)
    for _ in 0..<6 { root.deleteLastPathComponent() }
    return root
  }()
  /// The only places that touch sound.
  private static let sound = [
    "shared/Packages/XinuSpeech/Sources/System/", "ios/Platform/Speech/",
    "mac-client/Platform/Speech/",
    // What a camera of the owner hears while they look at it.
    "shared/Packages/XinuRooms/Sources/XinuRooms/LookSpeaker.swift",
  ]

  private static let voice = "shared/Packages/XinuSpeech/Sources/System/VoiceMaker.swift"

  private static func files(_ endings: Set<String>) throws -> [(path: String, text: String)] {
    var all: [(String, String)] = []
    for folder in ["shared/Packages", "ios", "mac-client"] {
      let base = apps.appending(path: folder)
      let found = try #require(FileManager.default.enumerator(atPath: base.path))
      for case let path as String in found {
        guard endings.contains((path as NSString).pathExtension),
          !path.contains(".build/"), !path.contains("Tests/")
        else { continue }
        all.append(
          ("\(folder)/\(path)", try String(contentsOf: base.appending(path: path), encoding: .utf8))
        )
      }
    }
    return all
  }

  @Test func nothingCanSendOrKeepSound() throws {
    let banned = [
      // These may ask a server.
      "SFSpeechRecognizer", "SFSpeechURLRecognitionRequest",
      "SFSpeechAudioBufferRecognitionRequest",
      // These write sound to a file.
      "AVAudioFile", "AVAudioRecorder", "AVAssetWriter", "ExtAudioFile", "AudioFileCreate",
      ".write(utterance", "AVCaptureAudioFileOutput",
    ]
    let files = try Self.files(["swift"])
    #expect(files.count > 100)
    for file in files {
      // The demo makes a short film without any sound for the page that shows one.
      let isFilm = file.path == "shared/Packages/XinuFeatures/Demo/DemoFilm.swift"
      if isFilm { #expect(!file.text.contains(/(?i)audio/)) }
      // It lets a voice speak into memory, where the engine plays it that also listens. That has no way to a file either.
      var file = file
      if file.path == Self.voice {
        file.text.replace("synthesizer.write(utterance, toBufferCallback:", with: "")
      }
      for word in banned where !(isFilm && word == "AVAssetWriter") {
        #expect(!file.text.contains(word), "\(file.path) has \(word)")
      }
    }
  }

  /// What touches sound has no way to a server, a file, a log or the settings, and none to what is synced.
  @Test func whatTouchesSoundKeepsAndSendsNothing() throws {
    let ways =
      /\b(?:URLSession|URLRequest|NWConnection|FileManager|FileHandle|OutputStream|UserDefaults|Logger|os_log|NSLog|print|dump)\b|\.write\(|import (?:XinuSync|XinuStore|XinuLink|Network|OSLog|os)\b/
    let files = try Self.files(["swift"]).filter { file in
      Self.sound.contains { file.path.hasPrefix($0) }
    }
    #expect(files.count >= 5)
    for var file in files {
      if file.path == Self.voice {
        file.text.replace("synthesizer.write(utterance, toBufferCallback:", with: "")
      }
      let found = file.text.matches(of: ways).map { String($0.output) }
      #expect(found.isEmpty, "\(file.path) has \(found)")
    }
  }

  @Test func onlyTheNamedPlacesTouchSound() throws {
    let imports =
      /(?m)^\s*(?:@preconcurrency )?import (?:Speech|AVFAudio|CoreAudio|AudioToolbox|CallKit)\b/
    var seen = 0
    for file in try Self.files(["swift"]) where file.text.contains(imports) {
      seen += 1
      #expect(Self.sound.contains { file.path.hasPrefix($0) }, "\(file.path) touches sound")
    }
    #expect(seen > 0)
  }

  /// But for the iPhone, where a call that the owner has taken over goes on in their pocket. A talk with a bot ends with
  /// the app in front, as `Talk` hears of `away`.
  @Test func noAppGoesOnWithSoundInTheBackground() throws {
    for file in try Self.files(["yml", "plist", "entitlements", "xcconfig"]) {
      let modes = file.text.split(separator: "\n").filter { $0.contains("UIBackgroundModes") }
      for line in modes where file.path != "ios/project.yml" {
        #expect(!line.contains("audio"), "\(file.path): \(line)")
      }
      if !file.path.hasPrefix("ios/Config/XinuPhone-") {
        #expect(!file.text.contains("<string>audio</string>"), "\(file.path)")
      }
      #expect(!file.text.contains("NSSpeechRecognitionUsageDescription"), "\(file.path)")
    }
  }
}
