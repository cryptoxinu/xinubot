import Foundation
import XinuProtocol
import XinuVaultBox

extension VaultSealer {
  /// Takes every value that this run was given out of texts that it is about to read (R-319).
  func scrub(_ p: VaultScrubParams) throws -> VaultScrubResult {
    guard let given = releases.given(to: p.run) else {
      throw HelperFailure(.notFound, "nobody here knows what this run was given")
    }
    var found = 0
    let texts = p.texts.map { text in
      var bytes = Array(text.utf8)
      for one in given {
        let hits = Spellings(one.value).ranges(in: bytes)
        guard !hits.isEmpty else { continue }
        found += hits.count
        let words = Array("[vault: \(one.title)]".utf8)
        for hit in hits.reversed() { bytes.replaceSubrange(hit, with: words) }
      }
      return String(decoding: bytes, as: UTF8.self)
    }
    return .init(texts: texts, found: found)
  }
}

extension Spellings {
  init(_ value: SecretBytes) { self.init(bytes: Array(value.bytes)) }
}
