import Foundation
import Security

/// Whose program a file must be.
public struct SigningIdentity: Sendable, Equatable {
  public let team: String
  public let identifier: String
  public init(team: String, identifier: String) {
    self.team = team
    self.identifier = identifier
  }

  /// Nil when a part could change the meaning of the rule.
  public var requirement: String? {
    let isPlain = { (text: String) in
      !text.isEmpty
        && text.utf8.allSatisfy {
          (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45
            || $0 == 46
        }
    }
    guard isPlain(team), isPlain(identifier) else { return nil }
    return "anchor apple generic and identifier \"\(identifier)\""
      + " and certificate leaf[subject.OU] = \"\(team)\""
  }
}

extension SigningIdentity {
  /// Who signed the program that asks. Nil for one that no team has signed. macOS has checked the signature before it
  /// let the program run, and ends it when a page of it is another.
  public static func ofThisProgram() -> SigningIdentity? {
    var own: SecCode?
    var file: SecStaticCode?
    var facts: CFDictionary?
    guard SecCodeCopySelf([], &own) == errSecSuccess, let own,
      SecCodeCopyStaticCode(own, [], &file) == errSecSuccess, let file,
      SecCodeCopySigningInformation(file, SecCSFlags(rawValue: kSecCSSigningInformation), &facts)
        == errSecSuccess,
      let facts = facts as? [String: Any],
      let team = facts[kSecCodeInfoTeamIdentifier as String] as? String,
      let identifier = facts[kSecCodeInfoIdentifier as String] as? String
    else { return nil }
    return SigningIdentity(team: team, identifier: identifier)
  }

  /// The same names with another last word: `org.example.place` knows `org.example.host`. Nil when this one does not
  /// end in the word that is given.
  public func beside(_ last: String, _ other: String) -> SigningIdentity? {
    guard identifier.hasSuffix(".\(last)") else { return nil }
    return SigningIdentity(team: team, identifier: String(identifier.dropLast(last.count)) + other)
  }
}

public protocol CodeChecking: Sendable {
  /// True when the signature is whole and of this identity. For a bundle, everything inside it counts.
  func isSigned(_ path: String, by identity: SigningIdentity) -> Bool
}

public struct SystemCodeCheck: CodeChecking {
  public init() {}

  public func isSigned(_ path: String, by identity: SigningIdentity) -> Bool {
    var code: SecStaticCode?
    var requirement: SecRequirement?
    guard let text = identity.requirement,
      SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess,
      SecStaticCodeCreateWithPath(URL(filePath: path) as CFURL, [], &code) == errSecSuccess,
      let code, let requirement
    else { return false }
    let flags = SecCSFlags(
      rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate | kSecCSCheckNestedCode
        | kSecCSRestrictSymlinks)
    return SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess
  }
}
