import Foundation
import XinuProtocol
import XinuSigning

/// One send of a series, checked like a send of its own.
public struct VerifiedPart: Sendable, Equatable {
  public let member: SeriesMember
  public let content: ActionContent
  public let text: String
}

/// All sends that one draft goes out as, in their order. One yes covers exactly these, each once.
public struct VerifiedSeries: Sendable, Equatable {
  public let id: String
  public let parts: [VerifiedPart]
}

/// As `String.trim()` on the Mac cuts it: the byte order mark goes, and a space of no width stays.
public func cutEnds(_ text: String) -> String { text.trimmingCharacters(in: ends) }
private let ends = CharacterSet(
  charactersIn:
    "\t\n\u{0B}\u{0C}\r \u{A0}\u{1680}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}"
).union(CharacterSet(charactersIn: "\u{2000}"..."\u{200A}"))

/// The posts of a text, as `partsIn` of the daemon cuts them: a line of dashes alone parts one from the next.
public func partsOfSeries(_ text: String) -> [String] {
  // By single code points, as there. A Swift character can hold two of them, such as the end of a line on Windows.
  let line = /(?:\A|\r?\n)[ \t]*-{3,}[ \t]*(?=\r?\n|\z)/.matchingSemantics(.unicodeScalar)
  return text.split(separator: line, omittingEmptySubsequences: false)
    .map { cutEnds(String($0)) }.filter { !$0.isEmpty }
}

/// Every send of a series is hashed here and is one of the parts that the owner saw, in their order. The first is the one
/// that the draft names, and each later one follows the one before it and says nothing else of its own.
func verify(
  _ series: PreparedSeries, of answer: PrepareAnswer, text: String, signature: String?
) throws -> VerifiedSeries {
  let shown = partsOfSeries(text).map { part in signature.map { "\(part)\n\n\($0)" } ?? part }
  let members = series.members
  guard members.count > 1, members.count == shown.count, !answer.choices.contains(.task),
    !answer.choices.contains(.always), answer.grant == nil,
    Set(members.map(\.actionId)).count == members.count,
    let first = members.first, first.actionId == answer.actionId, first.content == answer.content,
    first.digest == answer.digest
  else { throw VerifyError.seriesMismatch }
  var parts: [VerifiedPart] = []
  for (member, words) in zip(members, shown) {
    guard try actionDigest(member.content) == member.digest else {
      throw VerifyError.digestMismatch
    }
    guard words.utf8.elementsEqual(member.text.utf8),
      sha256Hex(words) == member.content.payloadSha256
    else { throw VerifyError.payloadMismatch }
    var alike = member.content
    (alike.target, alike.payloadSha256) = (first.content.target, first.content.payloadSha256)
    guard alike == first.content else { throw VerifyError.seriesMismatch }
    if let before = parts.last {
      let target = member.content.target
      guard target["follows"] == .string(before.member.actionId),
        target["account"] == first.content.target["account"],
        target["channel"] == first.content.target["channel"], target["attachments"] == .array([]),
        Set(target.keys) == ["channel", "account", "follows", "attachments"]
      else { throw VerifyError.seriesMismatch }
    }
    parts.append(
      VerifiedPart(
        member: SeriesMember(actionId: member.actionId, digest: member.digest),
        content: member.content, text: member.text))
  }
  return VerifiedSeries(id: series.seriesId, parts: parts)
}
