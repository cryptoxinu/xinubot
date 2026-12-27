import Foundation
import XinuProtocol
import XinuVaultBox

/// The whole vault in one file that a passphrase opens (rule 35).
public struct VaultExport: Sendable {
  public let file: Data
  public let count: Int
  /// The names of what this device could not open. It is not in the file.
  public let left: [String]
}

/// What stands in the file, for the owner to read and for another program to take.
struct VaultExportContent: Encodable {
  struct Item: Encodable {
    struct Field: Encodable {
      let name: String
      let value: String
      let secret: Bool
    }
    let kind: String
    let title: String
    let space: String
    let person: String?
    let sites: [String]
    let fields: [Field]
  }
  let format = "xinu-vault/1"
  let madeAt: Date
  let items: [Item]
}

extension VaultDesk {
  /// So short a passphrase is not taken: whoever finds the file can try as many as they like.
  public nonisolated static let shortestPassphrase = 12

  /// The owner's own act: one gesture opens everything here, and only what is sealed again leaves this function. Neither the
  /// Mac nor any file on this device sees a value.
  public func export(with passphrase: String, reason: String) async throws -> VaultExport {
    guard let workspace else { throw VaultProblem.needsLink }
    guard content.opens else { throw VaultProblem.cannotOpen }
    var ready: [(VaultItem, VaultEnvelopeAnswer)] = []
    var left: [String] = []
    for item in content.items {
      do { ready.append((item, try await sealed(item))) } catch VaultProblem.needsLink {
        throw VaultProblem.needsLink
      } catch is VaultProblem { left.append(item.title) }
    }
    let gesture = try await workspace.gesture(.open, reason: reason)
    let (all, madeAt, work) = (ready, workspace.now(), exportWork)
    let words = SecretBytes(copying: passphrase.precomposedStringWithCanonicalMapping.utf8)
    let (file, closed) = try await Task.detached {
      var items: [VaultExportContent.Item] = []
      var closed: [String] = []
      for (item, sealed) in all {
        do {
          let owner = try OwnerKey(sealed.ownerWrap, for: sealed.ownerPub, with: gesture)
          items.append(try .init(item, owner.open(sealed.envelope)))
        } catch is VaultBroken { closed.append(item.title) }
      }
      let encoder = JSONEncoder()
      encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
      encoder.dateEncodingStrategy = .iso8601
      var plain = try encoder.encode(VaultExportContent(madeAt: madeAt, items: items))
      defer { plain.wipe() }
      return (try PassphraseFile(work: work).sealed(plain, with: words), closed)
    }.value
    left += closed
    return VaultExport(file: file, count: all.count - closed.count, left: left)
  }
}

extension VaultExportContent.Item {
  fileprivate init(_ item: VaultItem, _ fields: [VaultFieldBytes]) throws {
    let sites = item.places.compactMap { place -> String? in
      guard case .site(let site) = place else { return nil }
      return site.origin
    }
    self.init(
      kind: item.kind.rawValue, title: item.title, space: item.space, person: item.person,
      sites: sites,
      fields: try fields.map { .init(name: $0.name, value: try $0.value.text(), secret: $0.secret) }
    )
  }
}
