import Foundation
import Security
import Synchronization
import XinuPlatform
import XinuProtocol
import XinuSigning

/// The extension cannot open the mirror. Only these small, already drawn faces cross to it,
/// under the same access group as a push, and only while the device is unlocked.
public struct NoticePictures: Sendable {
  public static let limit = 16
  private struct Still: Codable {
    let needs: Data
    let done: Data
  }

  private let read: @Sendable (String) throws -> Data?
  private let write: @Sendable (String, Data) throws -> Void
  private let prune: @Sendable (Set<String>) throws -> Void

  init(service: String, group: String?) {
    let name = service + ".notice-pictures"
    @Sendable func entry(_ account: String) -> KeychainItem {
      KeychainItem(
        service: name, account: account, group: group,
        access: kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String)
    }
    read = { try entry($0).read() }
    write = { try entry($0).write($1) }
    prune = { kept in
      for account in try KeychainItem.accounts(service: name, group: group)
      where !kept.contains(account) {
        try entry(account).delete()
      }
    }
  }

  #if DEBUG
    init() {
      let files = MemoryPictures()
      read = { name in files.values.withLock { $0[name] } }
      write = { name, data in files.values.withLock { $0[name] = data } }
      prune = { kept in files.values.withLock { $0 = $0.filter { kept.contains($0.key) } } }
    }
  #endif

  /// Neither names nor digests go into searchable Keychain attributes.
  private func account(_ keys: KeyRef, _ bot: Slug, _ digest: Sha256) -> String? {
    guard !bot.isEmpty, digest.wholeMatch(of: /[a-f0-9]{64}/) != nil else { return nil }
    return sha256Hex("\(keys)\n\(bot)\n\(digest)")
  }

  public func clear() throws { try prune([]) }

  public func keepOnly(_ pictures: [Slug: Sha256], for keys: KeyRef) throws {
    try prune(Set(pictures.prefix(Self.limit).compactMap { account(keys, $0.key, $0.value) }))
  }

  public func keep(
    needs: Data, done: Data, bot: Slug, digest: Sha256, for keys: KeyRef
  ) throws {
    guard let name = account(keys, bot, digest), needs.count <= 64 * 1024, done.count <= 64 * 1024
    else { return }
    let encoder = PropertyListEncoder()
    encoder.outputFormat = .binary
    let data = try encoder.encode(Still(needs: needs, done: done))
    if try read(name) != data { try write(name, data) }
  }

  func picture(_ body: PushBody, for keys: KeyRef) -> Data? {
    let pose: KeyPath<Still, Data>
    switch body.kind {
    case "answer", "result", "text", "digest": pose = \.done
    case "approval", "question", "draft", "challenge", "sign_in", "screen_help", "files",
      "hand_back", "redact_review", "file_handoff":
      pose = \.needs
    default: return nil
    }
    guard let bot = body.bot, let digest = body.picture,
      let name = account(keys, bot, digest), body.title != Notice.plainTitle,
      body.body != Notice.plainBody, let data = try? read(name),
      let still = try? PropertyListDecoder().decode(Still.self, from: data)
    else { return nil }
    return still[keyPath: pose]
  }
}

#if DEBUG
  private final class MemoryPictures: Sendable {
    let values = Mutex<[String: Data]>([:])
  }
#endif
