import Foundation
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The picture as it was picked, for a tile whose copy goes unless the owner says otherwise.
struct Original: Equatable {
  let block: AttachmentBlock
  let copy: AttachmentBlock
}

/// What the owner adds to a message. Until they send it, it stays on this device (rule 7).
extension ThreadModel {
  /// So many files go with one message (R-182).
  static let mostFiles = 30

  /// One after the other, in the order they were picked, so thirty photos are never in memory together.
  func take(_ items: [PickedItem]) async {
    let room = max(0, Self.mostFiles - attachments.count - attaching)
    let taken = items.prefix(room)
    var troubles: [String] = []
    if items.count > room { troubles.append("One message takes \(Self.mostFiles) files at most.") }
    attaching += taken.count
    var unread = 0
    for item in taken {
      do { try await take(item.load()) } catch let error as WorkspaceError {
        troubles.append(Words.problem(error))
      } catch { unread += 1 }
      attaching -= 1
    }
    if unread > 0 {
      troubles.append(
        items.count == 1
          ? "This file cannot be read." : "\(unread) of \(items.count) cannot be read."
      )
    }
    // The same reason counts once, however many files it met.
    var said: Set<String> = []
    let words = troubles.filter { said.insert($0).inserted }.joined(separator: " ")
    if !words.isEmpty { problem = words }
  }

  private func take(_ file: PickedFile) async throws {
    if let copy = await Preparation.copy(of: file) {
      let block = try await workspace.attach(
        copy.data, name: copy.name, mediaType: Preparation.Prepared.mediaType)
      // One that is too large to be sent goes as its copy, and there is nothing to choose.
      if file.data.count <= Workspace.largestFile, file.data != copy.data {
        let whole = try await keep(file)
        originals[block.blob] = Original(block: whole, copy: block)
        originals[whole.blob] = originals[block.blob]
      }
      add(block)
      if file.isLive { leftOut = "The moving part of a live photo is not sent." }
    } else if file.isPhoto {
      throw PickedItem.Unreadable()
    } else {
      add(try await keep(file))
    }
  }

  private func keep(_ file: PickedFile) async throws -> AttachmentBlock {
    try await workspace.attach(
      file.data, name: file.name,
      mediaType: file.type.preferredMIMEType ?? "application/octet-stream")
  }

  private func add(_ block: AttachmentBlock) { replaceFiles(attachments + [block]) }

  /// The same file can be there twice, so it is its place that counts.
  func remove(at index: Int) {
    guard attachments.indices.contains(index) else { return }
    var files = attachments
    let gone = files.remove(at: index)
    replaceFiles(files)
    if files.isEmpty { leftOut = nil }
    forgetFiles([gone])
  }

  func hasOriginal(at index: Int) -> Bool {
    attachments.indices.contains(index) && originals[attachments[index].blob] != nil
  }

  func isOriginal(at index: Int) -> Bool {
    hasOriginal(at: index)
      && originals[attachments[index].blob]?.block.blob == attachments[index].blob
  }

  /// With the place it was taken and all that the camera noted, as the owner asked for it.
  func send(original: Bool, at index: Int) {
    guard hasOriginal(at: index), let both = originals[attachments[index].blob] else { return }
    var files = attachments
    files[index] = original ? both.block : both.copy
    replaceFiles(files)
  }

  /// The copies on this device that nothing names any more. What a message that waits names stays.
  func forgetFiles(_ blocks: [AttachmentBlock]) {
    let still = Set(attachments.map(\.blob))
    var names: Set<Sha256> = []
    for block in blocks {
      guard let both = originals[block.blob] else {
        if !still.contains(block.blob) { names.insert(block.blob) }
        continue
      }
      guard !still.contains(both.block.blob), !still.contains(both.copy.blob) else { continue }
      names.formUnion([both.block.blob, both.copy.blob])
    }
    for name in names { originals[name] = nil }
    guard !names.isEmpty else { return }
    afterSaving { await $0.forget(Array(names)) }
  }
}
