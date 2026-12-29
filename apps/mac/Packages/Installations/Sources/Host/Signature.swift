#if os(macOS)
  import Foundation
  import Security

  /// Who built this program, as its own signature says. A build carries no name of its builder in the code (CHANGES 758).
  struct Signature {
    let team: String
    /// What the names of all programs of one builder begin with.
    let prefix: String

    var anchor: String {
      "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
        + " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
        + " and certificate leaf[subject.OU] = \"\(team)\""
    }
    var host: String { "\(anchor) and identifier \"\(prefix).host\"" }

    static func ofThisProgram() throws -> Signature {
      let unsigned = ActFault(
        "this program is not signed by a builder. Take it from Xinu Host.app of a release")
      var code: SecCode?
      var still: SecStaticCode?
      guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
        SecCodeCheckValidity(code, [], nil) == errSecSuccess,
        SecCodeCopyStaticCode(code, [], &still) == errSecSuccess, let still
      else { throw unsigned }
      let words = try facts(still)
      guard let team = words[kSecCodeInfoTeamIdentifier as String] as? String,
        let name = words[kSecCodeInfoIdentifier as String] as? String,
        let end = [".install", ".warden"].first(where: name.hasSuffix)
      else { throw unsigned }
      let prefix = String(name.dropLast(end.count))
      let isPlain = { (text: String) in
        !text.isEmpty
          && text.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "-.".contains($0)) }
      }
      guard isPlain(team), isPlain(prefix) else { throw unsigned }
      return Signature(team: team, prefix: prefix)
    }

    /// From what the signature seals, so that it is another one for each other build.
    static func digest(of app: String) throws -> String {
      var code: SecStaticCode?
      guard SecStaticCodeCreateWithPath(URL(filePath: app) as CFURL, [], &code) == errSecSuccess,
        let code, let unique = try facts(code)[kSecCodeInfoUnique as String] as? Data
      else { throw ActFault("the signature of \(app) could not be read") }
      return SHA.hex(unique)
    }
    private static func facts(_ code: SecStaticCode) throws -> [String: Any] {
      var info: CFDictionary?
      guard
        SecCodeCopySigningInformation(
          code, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
        let words = info as? [String: Any]
      else { throw ActFault("a signature could not be read") }
      return words
    }
  }
#endif
