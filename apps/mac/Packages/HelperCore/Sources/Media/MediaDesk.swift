import CryptoKit
import Darwin
import Foundation
import XinuProtocol

/// The namespace `media` (L48): the copy of a picture that a model may get, and the words in it. It takes and gives
/// blobs of the daemon by their digests. It needs no right of macOS, so it has no switch, and it asks no network.
public struct MediaDesk: NamespaceHandling {
  /// The bytes of a stored file, the same bound as in the daemon.
  static let largestIn = 50 * 1024 * 1024
  /// Of a recording, which is read piece by piece. The same bound as in the daemon.
  static let largestSound = 300 * 1024 * 1024
  /// No JPEG of the sizes made here comes near it, and no samples of one piece of a recording.
  static let largestOut = 24 * 1024 * 1024

  let blobs: URL
  let steps: any MediaSteps

  public init(data: URL, tool: String) {
    self.init(
      blobs: data.appending(path: "blobs", directoryHint: .isDirectory),
      steps: MediaTool(path: tool))
  }
  init(blobs: URL, steps: any MediaSteps) {
    self.blobs = blobs
    self.steps = steps
  }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    switch method {
    case .mediaConvert:
      let p = try fromJSON(MediaConvertParams.self, params)
      return try await p.photo == true ? photo(p.blob) : copy(p.blob, page: nil)
    case .mediaPage:
      let p = try fromJSON(MediaPageParams.self, params)
      return try await copy(p.blob, page: p.page)
    case .mediaText:
      let p = try fromJSON(MediaTextParams.self, params)
      let drawn = try await step(.draw, p.blob, with: p.page.map { [String($0)] } ?? [])
      let (output, isCareful) = await words(in: drawn.bytes)
      let read = try said(output)
      return try jsonValue(
        MediaText(
          text: read.facts.text ?? "", confidence: read.facts.confidence ?? 0,
          coverage: read.facts.coverage ?? 0, careful: isCareful, pages: drawn.facts.pages))
    case .mediaHear: return try await hear(try fromJSON(MediaHearParams.self, params))
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
  }

  /// One piece of a recording. The file is opened in the sandbox, and the recogniser gets the samples that come out of it
  /// and nothing else. Neither has a way to anybody outside, but for the model that `load` brings from the system's source.
  private func hear(_ p: MediaHearParams) async throws -> JSONValue {
    let cut = try await step(
      .sound, p.blob, with: [String(p.from), String(p.most)], largest: Self.largestSound)
    guard let length = cut.facts.length else {
      throw HelperFailure(.toolFailed, "the sound has another form")
    }
    let words = (p.language.map { [$0] } ?? []) + (p.load == true ? ["load"] : [])
    let heard = try said(await steps.run(.hear, with: words, input: .data(cut.bytes))).facts
    guard let state = heard.state else {
      throw HelperFailure(.toolFailed, "the recogniser gave nothing")
    }
    let lines = (heard.lines ?? []).map {
      MediaLine(at: $0.at + p.from, end: $0.end + p.from, text: $0.text)
    }
    return try jsonValue(
      MediaHeard(state: state, lines: lines, length: length, language: heard.language ?? ""))
  }

  /// Each reader has a process of its own, as one that waits for the Mac holds up the other. Which of them has answered
  /// is said, for the quick one misses what the careful one finds.
  private func words(in picture: Data) async -> (Data?, isCareful: Bool) {
    if let read = await steps.run(.read, with: [], input: .data(picture)) { return (read, true) }
    return (await steps.run(.skim, with: [], input: .data(picture)), false)
  }

  /// The photo of a bot, cut to the square around what matters, in the two sizes that are shown.
  private func photo(_ blob: String) async throws -> JSONValue {
    let drawn = try await step(.photo, blob, with: [])
    // One that breaks whoever looks for a face, or that waits too long for its turn, still has a middle.
    let framed = await steps.run(.frame, with: [], input: .data(drawn.bytes))
    let made =
      if let framed { try said(framed) } else {
        try said(await steps.run(.middle, with: [], input: .data(drawn.bytes)))
      }
    guard let width = made.facts.width, let height = made.facts.height,
      let split = made.facts.split, 0 < split, split <= made.bytes.count
    else { throw otherForm }
    let (large, small) = (Data(made.bytes.prefix(split)), Data(made.bytes.dropFirst(split)))
    return try jsonValue(
      MediaCopy(
        blob: try keep(large), size: large.count, width: width, height: height,
        small: small.isEmpty ? nil : MediaSmall(blob: try keep(small), size: small.count)))
  }

  private var otherForm: HelperFailure {
    HelperFailure(.toolFailed, "the copy of the picture has another form")
  }

  private func copy(_ blob: String, page: Int?) async throws -> JSONValue {
    let made = try await step(.copy, blob, with: page.map { [String($0)] } ?? [])
    guard let width = made.facts.width, let height = made.facts.height, !made.bytes.isEmpty else {
      throw otherForm
    }
    let digest = try keep(made.bytes)
    return try jsonValue(
      MediaCopy(
        blob: digest, size: made.bytes.count, width: width, height: height,
        takenAt: made.facts.takenAt, pages: made.facts.pages))
  }

  /// An upload of the daemon, which takes it over under its own name. What it does not take goes at its next start.
  private func keep(_ bytes: Data) throws -> String {
    let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    let path = blobs.appending(path: ".up-media-\(digest)").path(percentEncoded: false)
    unlink(path)
    let file = Darwin.open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
    guard file >= 0 else { throw stored(errno) }
    let handle = FileHandle(fileDescriptor: file, closeOnDealloc: true)
    do { try handle.write(contentsOf: bytes) } catch {
      let why = errno
      unlink(path)
      throw stored(why)
    }
    return digest
  }
  private func stored(_ why: Int32) -> HelperFailure {
    HelperFailure(
      [ENOSPC, EDQUOT].contains(why) ? .diskLow : .toolFailed, "the copy cannot be stored (\(why))")
  }

  private func step(
    _ step: MediaStep, _ blob: String, with words: [String], largest: Int = largestIn
  ) async throws -> MediaAnswer {
    // The schema has checked that it is a digest, so it can name nothing outside the folder.
    let path = blobs.appending(path: blob).path(percentEncoded: false)
    let file = Darwin.open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
    guard file >= 0 else { throw HelperFailure(.notFound, "there is no such file") }
    let handle = FileHandle(fileDescriptor: file, closeOnDealloc: true)
    var facts = stat()
    guard fstat(file, &facts) == 0, facts.st_mode & S_IFMT == S_IFREG,
      facts.st_size <= largest
    else {
      throw HelperFailure(.tooLarge, "the file is larger than \(largest / 1024 / 1024) MB")
    }
    return try said(await steps.run(step, with: words, input: .file(handle)))
  }

  /// One line of JSON, then the picture.
  private func said(_ output: Data?) throws -> MediaAnswer {
    guard let output, let end = output.firstIndex(of: 10),
      let facts = try? JSONDecoder().decode(MediaFacts.self, from: output[..<end])
    else {
      throw HelperFailure(
        .toolFailed, "the file broke the program that opened it, or took too long")
    }
    if let code = facts.code {
      let codes: [String: ErrorCode] = ["too_large": .tooLarge, "not_now": .toolFailed]
      throw HelperFailure(codes[code] ?? .invalidFile, facts.message ?? "it cannot be read")
    }
    return MediaAnswer(facts: facts, bytes: Data(output[output.index(after: end)...]))
  }
}

struct MediaFacts: Decodable, Sendable {
  var code: String?
  var message: String?
  var width: Int?
  var height: Int?
  var takenAt: String?
  var pages: Int?
  var text: String?
  var confidence: Int?
  var coverage: Int?
  var length: Int?
  var state: MediaHeard.State?
  var lines: [MediaLine]?
  var language: String?
  var split: Int?
}
struct MediaAnswer: Sendable {
  let facts: MediaFacts
  let bytes: Data
}

public enum MediaStep: String, Sendable {
  case copy, photo, draw, read, skim, sound, hear, frame, middle
}
public enum MediaInput: Sendable {
  case file(FileHandle)
  case data(Data)
}
/// Nil when the step broke, took too long or wrote too much.
protocol MediaSteps: Sendable {
  func run(_ step: MediaStep, with words: [String], input: MediaInput) async -> Data?
}

/// Runs `xinu-media`, one process for one step.
struct MediaTool: MediaSteps {
  let path: String
  /// Of one step. The daemon waits a little longer than for three of them.
  var patience: Double = 25
  /// Of the recogniser for one piece, and when it has to load its model first.
  static let hearing = 5.0 * 60
  static let loading = 20.0 * 60

  func run(_ step: MediaStep, with words: [String], input: MediaInput) async -> Data? {
    let arguments = [step.rawValue] + words
    let isOutside = ![.read, .skim, .hear, .frame, .middle].contains(step)
    let patience =
      step != .hear ? patience : words.contains("load") ? Self.loading : Self.hearing
    let command = RunningCommand(
      isOutside ? "/usr/bin/sandbox-exec" : path,
      isOutside
        ? ["-p", Self.sandbox(for: step), "-D", "TOOL=\(path)", path] + arguments : arguments,
      grace: 0, input: input, largest: MediaDesk.largestOut, mergesErrors: false)
    guard let ended = await command.result(patience: patience), ended.status == 0 else {
      return nil
    }
    return ended.output
  }

  static func sandbox(for step: MediaStep) -> String {
    step == .sound ? soundSandbox : pictureSandbox
  }

  /// The program, the frameworks of the system and the two ends that it is given: no file of the owner, no network and
  /// no other program. Each reader can look up just the service it needs.
  /// `(deny default)` says nothing of `process-info`: without its lines it would read what other programs of the account
  /// were started with, keys among it (R-534). They are those of `ONLY_OWN_PROCESSES` in the shell of the daemon, and
  /// stand behind the rule that allows `sysctl-read`.
  private static let common = """
    (version 1)
    (deny default)
    (allow process-exec (literal (param "TOOL")))
    (allow file-read* (literal (param "TOOL")))
    (allow file-read-metadata (path-ancestors (param "TOOL")))
    (allow file-read*
      (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/Library/Apple")
      (literal "/") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
    (allow file-write-data (literal "/dev/null"))
    (allow sysctl-read)
    (deny sysctl-read (sysctl-name-prefix "kern.proc"))
    (deny process-info*)
    (allow process-info* (target same-sandbox))
    """

  /// The system decoder for HEIC and AVIF has a sandbox of its own.
  private static let pictureSandbox = """
    \(common)
    (allow iokit-open (iokit-user-client-class "IOSurfaceRootUserClient"))
    (allow mach-lookup (global-name "com.apple.coremedia.videodecoder"))
    """

  /// AudioToolbox asks the registrar for the decoder when it sets the output format of a compressed recording.
  private static let soundSandbox = """
    \(common)
    (allow mach-lookup (global-name "com.apple.audio.AudioComponentRegistrar"))
    """
}
