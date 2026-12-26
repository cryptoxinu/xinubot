import Foundation
import Security

/// The names of this build as the signature of the program states them. `xinu-place` is one file, and who builds it is
/// known only when it is signed, so nothing that was compiled into it can say so (CHANGES 758).
public struct PlaceNames: Sendable, Equatable {
  public let team: String
  /// What the names of all programs of one builder begin with.
  let prefix: String

  public var place: String { "\(prefix)\(Self.ending)" }
  public var host: String { "\(prefix).host" }
  public var agent: String { "\(prefix).host.agent" }

  private static let ending = ".place"

  init?(_ signature: Signature?) {
    guard let signature, let team = signature.team, !team.isEmpty,
      signature.identifier.hasSuffix(Self.ending)
    else { return nil }
    self.team = team
    prefix = String(signature.identifier.dropLast(Self.ending.count))
    if prefix.isEmpty { return nil }
  }

  /// Nil for a program that nobody or somebody without a team has signed.
  public static func ofThisProgram() -> PlaceNames? {
    var code: SecCode?
    var still: SecStaticCode?
    guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
      SecCodeCheckValidity(code, [], nil) == errSecSuccess,
      SecCodeCopyStaticCode(code, [], &still) == errSecSuccess, let still
    else { return nil }
    return PlaceNames(Signature(of: still))
  }
}

/// Who a signature says that a program is.
struct Signature: Equatable {
  let identifier: String
  /// Nil in one that no team made.
  let team: String?
}

extension Signature {
  init?(of code: SecStaticCode) {
    var info: CFDictionary?
    let flags = SecCSFlags(rawValue: kSecCSSigningInformation)
    guard SecCodeCopySigningInformation(code, flags, &info) == errSecSuccess,
      let words = info as? [String: Any],
      let identifier = words[kSecCodeInfoIdentifier as String] as? String
    else { return nil }
    self.init(
      identifier: identifier, team: words[kSecCodeInfoTeamIdentifier as String] as? String)
  }

  init?(at path: String) {
    var code: SecStaticCode?
    guard SecStaticCodeCreateWithPath(URL(filePath: path) as CFURL, [], &code) == errSecSuccess,
      let code
    else { return nil }
    self.init(of: code)
  }
}
