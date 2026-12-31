import Foundation
import Synchronization

/// What is kept of the words of one `xinu-vm`: why its guest failed (CHANGES 1821). Whatever else stands there is the
/// framework's, and may name a file of the owner. Whoever breaks out of a guest can write here too, so it is little.
final class MachineLog: Sendable {
  static let mark = "the guest "
  static let mostLines = 20
  /// Of one line. The rest of it is passed over.
  static let longest = 8 * 1024
  static let mostWords = 300
  static let mostCodes = 4

  private struct Now {
    var rest = Data()
    var lines = 0
  }
  private let state = Mutex(Now())
  private let log: @Sendable (Data) -> Void

  init(_ log: @escaping @Sendable (Data) -> Void) { self.log = log }

  /// It comes in pieces of any size.
  func take(_ data: Data) {
    let kept = state.withLock { now in
      var kept: [String] = []
      var data = data
      while let end = data.firstIndex(of: 10) {
        now.rest += data[..<end].prefix(Self.longest - now.rest.count)
        if now.lines < Self.mostLines, let words = Self.words(now.rest) {
          now.lines += 1
          kept.append(words)
        }
        now.rest = Data()
        data = data[(end + 1)...]
      }
      now.rest += data.prefix(Self.longest - now.rest.count)
      return kept
    }
    for words in kept { log(Data("\(words)\n".utf8)) }
  }

  /// The words up to what the framework adds for programs, or up to the first path: nobody can say where one ends, as a
  /// name may hold anything. Of what follows only the kinds and numbers of the faults below are kept.
  static func words(_ line: Data) -> String? {
    let text = String(decoding: line, as: UTF8.self)
    guard text.hasPrefix(mark) else { return nil }
    let added = text.range(of: " UserInfo=")?.lowerBound ?? text.endIndex
    let path = startOfPath(in: text) ?? text.endIndex
    let end = min(added, path)
    let codes = text[end...].matches(of: #/Domain=([A-Za-z0-9._\-]+) Code=(-?[0-9]+)/#)
      .prefix(mostCodes).map { "\($0.output.1) \($0.output.2)" }
    var said = String.UnicodeScalarView()
    said.append(
      contentsOf: text[..<end].unicodeScalars.filter { $0.properties.generalCategory != .control })
    let more = path < added ? "…" : ""
    let below = codes.isEmpty ? "" : " (\(codes.joined(separator: ", ")))"
    return "\(String(said).prefix(mostWords))\(more)\(below)"
  }

  /// A slash after a letter or a digit begins none, as in "Input/output error".
  private static func startOfPath(in text: String) -> String.Index? {
    let signs = text.unicodeScalars
    return signs.indices.first { index in
      guard signs[index] == "/", index > signs.startIndex else { return false }
      let before = signs[signs.index(before: index)].properties
      return !before.isAlphabetic && before.numericType == nil
    }
  }
}
