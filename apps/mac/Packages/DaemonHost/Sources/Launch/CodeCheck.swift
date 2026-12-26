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

public protocol CodeChecking: Sendable {
  /// True when the signature is whole and of this identity. For a bundle, everything inside it counts.
  func isSigned(_ path: String, by identity: SigningIdentity) -> Bool
}

public struct SystemCodeCheck: CodeChecking {
  public init() {}

  public func isSigned(_ path: String, by identity: SigningIdentity) -> Bool {
    var requirement: SecRequirement?
    guard let text = identity.requirement,
      SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess,
      let requirement
    else { return false }
    return Self.isWhole(path, requirement)
  }

  /// Without a requirement it says nothing about who signed it. That is for a test alone, which has no signature of ours.
  static func isWhole(_ path: String, _ requirement: SecRequirement?) -> Bool {
    var code: SecStaticCode?
    guard SecStaticCodeCreateWithPath(URL(filePath: path) as CFURL, [], &code) == errSecSuccess,
      let code
    else { return false }
    let flags = SecCSFlags(
      rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate | kSecCSCheckNestedCode
        | kSecCSRestrictSymlinks)
    return SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess
  }
}
