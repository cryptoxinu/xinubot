import Darwin
import Foundation
import Security

/// Puts another helper in the place of this one, when whoever signed this one has signed it too (L60, rule 23). A build that
/// nobody signed has no such mark, and changes nothing.
struct HelperChange {
  let source: URL
  let place: URL
  /// Root's alone, like the place itself, so that what was looked at is what is taken.
  let beside: URL
  /// What the signature of the new one has to fulfil. Nil: nothing does.
  let rule: SecRequirement?

  init(of source: URL, to place: URL, beside: URL, rule: SecRequirement? = Self.ownRule) {
    self.source = source
    self.place = place
    self.beside = beside
    self.rule = rule
  }

  /// False when the old one stays.
  func make() -> Bool {
    let new = beside.path(percentEncoded: false)
    unlink(new)
    defer { unlink(new) }
    guard let rule, let program = try? Data(contentsOf: source),
      FileManager.default.createFile(
        atPath: new, contents: program, attributes: [.posixPermissions: 0o755])
    else { return false }
    var code: SecStaticCode?
    let flags = SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate)
    guard SecStaticCodeCreateWithPath(beside as CFURL, [], &code) == errSecSuccess, let code,
      SecStaticCodeCheckValidity(code, flags, rule) == errSecSuccess
    else { return false }
    return rename(new, place.path(percentEncoded: false)) == 0
  }

  static func rule(of file: URL) -> SecRequirement? {
    var code: SecStaticCode?
    guard SecStaticCodeCreateWithPath(file as CFURL, [], &code) == errSecSuccess, let code else {
      return nil
    }
    return rule(of: code)
  }

  static var ownRule: SecRequirement? {
    var (own, code): (SecCode?, SecStaticCode?) = (nil, nil)
    guard SecCodeCopySelf([], &own) == errSecSuccess, let own,
      SecCodeCopyStaticCode(own, [], &code) == errSecSuccess, let code
    else { return nil }
    return rule(of: code)
  }

  private static func rule(of code: SecStaticCode) -> SecRequirement? {
    var rule: SecRequirement?
    return SecCodeCopyDesignatedRequirement(code, [], &rule) == errSecSuccess ? rule : nil
  }
}
