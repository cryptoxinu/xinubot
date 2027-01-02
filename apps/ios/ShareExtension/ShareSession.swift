import Foundation
import Observation
import UniformTypeIdentifiers
import XinuShared

/// Takes what was shared and seals it for the app. It knows the public half of one key, can open nothing that it sealed,
/// and never talks to the Mac.
@MainActor @Observable
final class ShareSession {
  private(set) var step = ShareStep.reading
  private(set) var items: [SharedItem] = []
  /// Why some of the things could not be taken along, each reason once, or why it cannot be kept as it is.
  private(set) var left: [String] = []
  var comment = ""
  @ObservationIgnored private var writer: ShareWriter?

  func take(_ given: [NSItemProvider]) async {
    let begun: ShareWriter
    do { begun = try Self.begin() } catch {
      step = .failed(Self.words(error))
      return
    }
    writer = begun
    // One after the other: an extension has little memory.
    for provider in given {
      guard begun.items.count < ShareWriter.mostItems else {
        // Nothing more is loaded, for it could not go along.
        tell(Self.words(ShareError.tooMany))
        break
      }
      do { try await Self.take(provider, into: begun) } catch { tell(Self.words(error)) }
      items = begun.items
    }
    step = items.isEmpty ? .failed(left.first ?? "There is nothing here to share.") : .ready
    if items.isEmpty { discard() }
  }

  private func tell(_ why: String) { if !left.contains(why) { left.append(why) } }

  func askPlace() { if step == .ready { step = .place } }
  func back() { if step == .place { step = .ready } }

  /// `vault`: the space of the vault that it goes to. Nil: the app asks for a bot.
  func save(vault: String? = nil) {
    guard step == .ready || step == .place, let writer else { return }
    do {
      try writer.finish(
        comment: comment.trimmingCharacters(in: .whitespacesAndNewlines), vault: vault)
      self.writer = nil
      step = vault == nil ? .saved : .locked
    } catch ShareError.tooLong {
      // What they wrote stays in the field, to be made shorter.
      step = .ready
      tell("This is too long. Say it with fewer words.")
    } catch ShareError.full {
      discard()
      step = .failed(Self.words(ShareError.full))
    } catch {
      discard()
      step = .failed("This iPhone could not keep it. Nothing was saved.")
    }
  }

  func discard() {
    writer?.discard()
    writer = nil
  }

  private static func begin() throws -> ShareWriter {
    guard let folder = SharedFolder.standard, let address = folder.shareAddress() else {
      throw ShareError.notPaired
    }
    return try folder.outbox.begin(to: address.key, on: address.device)
  }

  private static func words(_ error: any Error) -> String {
    switch error as? ShareError {
    case .notPaired: "Open Xinu Bot once on this iPhone and pair it with your Mac first."
    case .full: "\(ShareOutbox.most) things wait already. Open Xinu Bot to send them first."
    case .tooLarge: "A file larger than 50 MB cannot go along."
    case .tooMany: "Only the first \(ShareWriter.mostItems) things go along."
    case .tooLong: "An address here is too long to go along."
    case .nothing, .unreadable, nil: "Something here could not be read."
    }
  }

  // MARK: Reading

  /// A file first, then an address, then words: a page in a browser hands over its address, and a file its place.
  private static func take(_ provider: NSItemProvider, into writer: ShareWriter) async throws {
    let types = provider.registeredContentTypes
    let isFile = types.contains { $0.conforms(to: .fileURL) }
    if !isFile, types.contains(where: { $0.conforms(to: .url) }) {
      guard let link = try await object(URL.self, of: provider), !link.isFileURL else {
        throw ShareError.nothing
      }
      return try writer.add(link)
    }
    // A name with an ending is that of a file, also where its words could be read.
    let isNamed = !((provider.suggestedName ?? "") as NSString).pathExtension.isEmpty
    if !isFile, !isNamed, types.contains(where: { $0.conforms(to: .plainText) }) {
      guard let text = try await object(String.self, of: provider) else {
        throw ShareError.nothing
      }
      return try writer.add(text)
    }
    let type = types.first { $0.conforms(to: .data) && !$0.conforms(to: .url) }
    guard let type else { throw ShareError.nothing }
    try await file(type, of: provider, into: writer)
  }

  private static func object<Value: _ObjectiveCBridgeable & Sendable>(
    _ kind: Value.Type, of provider: NSItemProvider
  ) async throws -> Value? where Value._ObjectiveCType: NSItemProviderReading {
    try await withCheckedThrowingContinuation { answer in
      _ = provider.loadObject(ofClass: kind) { value, problem in
        if let problem { answer.resume(throwing: problem) } else { answer.resume(returning: value) }
      }
    }
  }

  /// The system takes its file away when the closure ends, so it is sealed in there.
  private static func file(
    _ type: UTType, of provider: NSItemProvider, into writer: ShareWriter
  ) async throws {
    let given = provider.suggestedName
    try await withCheckedThrowingContinuation { (answer: CheckedContinuation<Void, any Error>) in
      _ = provider.loadFileRepresentation(for: type) { url, _, _ in
        answer.resume(
          with: Result {
            guard let url else { throw ShareError.nothing }
            try writer.add(
              file: url, name: name(given, type, url),
              type: type.preferredMIMEType ?? "application/octet-stream")
          })
      }
    }
  }

  private nonisolated static func name(_ given: String?, _ type: UTType, _ url: URL) -> String {
    let ending = type.preferredFilenameExtension ?? url.pathExtension
    guard let given, !given.isEmpty else { return url.lastPathComponent }
    let hasEnding = !(given as NSString).pathExtension.isEmpty
    return hasEnding || ending.isEmpty ? given : "\(given).\(ending)"
  }
}
