import Darwin
import Foundation
import MediaWork

// xinu-media: one step with one picture or PDF, from its input to its output: a line of JSON, then the bytes of a JPEG.
// A file can be made to break whoever opens it, and Xinu Host holds the keys, so Xinu Host never opens one itself.
// `copy`, `photo` and `draw` open what came from outside, in a sandbox that has nothing but the two ends. `read` and
// `skim` find the words, with care or quickly; the reader of the system works in no such sandbox, so it is only ever
// given what `draw` has made, and takes a JPEG alone. The same goes for sound (W37): `sound` opens a recording in the
// sandbox and gives plain samples, and `hear` has the recogniser of the system write down what is said in those.
// `frame` crops the JPEG from `photo` around a face. `middle` takes the centre without looking for a face.

/// Frameworks print what they like, so the answer has an end of its own.
let answer = FileHandle(fileDescriptor: dup(1))
_ = dup2(Darwin.open("/dev/null", O_WRONLY), 1)

struct Said: Encodable {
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
  var state: Heard.State?
  var lines: [HeardLine]?
  var language: String?
  /// Where the first of two pictures ends.
  var split: Int?
}
func say(_ said: Said, _ bytes: Data = Data()) throws {
  try answer.write(contentsOf: JSONEncoder().encode(said) + Data([10]) + bytes)
}

let arguments = CommandLine.arguments.dropFirst()
let page = arguments.dropFirst().first.flatMap { Int($0) }
do {
  // Seconds of the processor. Whatever takes more was made to.
  let seconds: rlim_t = arguments.first == "hear" ? 600 : 60
  var room = rlimit(rlim_cur: seconds, rlim_max: seconds)
  setrlimit(RLIMIT_CPU, &room)
  // A recording is read where it is needed: it can be larger than what this program may take.
  let data =
    arguments.first == "sound" ? Data() : try FileHandle.standardInput.readToEnd() ?? Data()
  switch arguments.first {
  case "copy", "draw", "photo":
    let purpose: Purpose =
      switch arguments.first {
      case "draw": .words
      case "photo": .photo
      default: .model
      }
    let drawn = try MediaWork.open(data, page: page, for: purpose)
    try say(
      Said(
        width: drawn.image.width, height: drawn.image.height, takenAt: drawn.takenAt,
        pages: drawn.pages),
      jpeg(
        // A photo is cut and written once more.
        drawn.image, quality: purpose == .model ? MediaLimits.quality : MediaLimits.readingQuality))
  case "read", "skim":
    let found = try words(in: openOwn(data), quick: arguments.first == "skim")
    try say(
      Said(text: found.text, confidence: found.confidence, coverage: found.coverage))
  case "sound":
    let times = arguments.dropFirst().compactMap { Int($0) }
    guard times.count == 2, times[0] >= 0, times[1] > 0 else { exit(2) }
    let piece = try soundPiece(of: 0, from: times[0], most: times[1])
    try say(Said(length: piece.length), piece.samples)
  case "hear":
    let named = arguments.dropFirst().first { $0 != "load" }
    let heard = try await hear(data, language: named, load: arguments.contains("load"))
    try say(Said(state: heard.state, lines: heard.lines, language: heard.language))
  case "frame", "middle":
    let photo = try openOwn(data)
    let part = square(
      for: arguments.first == "frame" ? try seen(in: photo) : Seen(),
      in: CGSize(width: photo.width, height: photo.height))
    let image = try cut(photo, to: part, side: FrameLimits.side)
    let large = try jpeg(image)
    // One that is small itself is the same for all places.
    let small =
      image.width > FrameLimits.smallSide
      ? try jpeg(cut(photo, to: part, side: FrameLimits.smallSide)) : Data()
    try say(Said(width: image.width, height: image.height, split: large.count), large + small)
  default: exit(2)
  }
} catch let fault as MediaFault {
  try? say(Said(code: fault.code.rawValue, message: fault.message))
} catch {
  // Xinu Host reads nothing from here. It is for whoever runs the tool by hand.
  try? FileHandle.standardError.write(contentsOf: Data("xinu-media: \(error)\n".utf8))
  exit(1)
}
