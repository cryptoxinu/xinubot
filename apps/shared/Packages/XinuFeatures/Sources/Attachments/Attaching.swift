import Foundation
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// A file on its way into the composer.
struct PickedReading: Identifiable, Equatable {
  enum State {
    /// The message waits for it.
    case awaited
    /// It took too long, or failed after that. The message can go without it.
    case late
    /// The owner asked for it once more. The message still does not wait.
    case again
  }

  let id = UUID()
  /// It came from the photos, where one can lie in iCloud.
  let isPhoto: Bool
  var state = State.awaited
}

/// What the owner adds to a message. Until they send it, it stays on this device (rule 7).
extension ComposerState {
  /// So many files go with one message (R-182).
  static let mostFiles = 30

  /// The message waits for so many files.
  var attaching: Int { readings.count { $0.state == .awaited } }
  var room: Int { max(0, Self.mostFiles - attachments.count - readings.count) }

  /// One after the other, in the order they were picked, so thirty photos are never in memory together. It returns when
  /// each is here or has taken too long. A late one comes in by itself.
  func take(_ items: [PickedItem]) async {
    // What stands in the store comes into the field first, or the files would be there twice.
    await hydrate()
    let taken = items.prefix(room).map { (item: $0, reading: PickedReading(isPhoto: $0.isPhoto)) }
    readings += taken.map(\.reading)
    lost = 0
    tellAwaited()
    var troubles: [String] = []
    if items.count > taken.count {
      troubles.append("One message takes \(Self.mostFiles) files at most.")
    }
    var unread = 0
    for (item, reading) in taken where readings.contains(reading) {
      switch await read(item, as: reading.id) {
      case .none: break
      case .words(let words): troubles.append(words)
      case .unread: unread += 1
      }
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

  private enum Trouble {
    case words(String)
    case unread
  }

  /// Waits for the file, but not for longer than `patience`.
  private func read(_ item: PickedItem, as id: PickedReading.ID) async -> Trouble? {
    let (isOver, over) = AsyncStream<Trouble?>.makeStream()
    let work = Task {
      let trouble = await bring(item, as: id)
      over.yield(trouble)
      over.finish()
    }
    works[id] = (item, work)
    let clock = Task { [patience] in
      guard (try? await patience()) != nil, !Task.isCancelled else { return }
      change(id, to: .late)
      over.finish()
    }
    defer { clock.cancel() }
    for await trouble in isOver { return trouble }
    return nil
  }

  /// What went wrong is told to who waits. A late one that fails stays where it is, to be tried again.
  private func bring(_ item: PickedItem, as id: PickedReading.ID) async -> Trouble? {
    var trouble: Trouble?
    do {
      let file = try await item.load()
      try Task.checkCancellation()
      try await take(file, as: id)
    } catch let error as WorkspaceError {
      trouble = .words(Words.problem(error))
    } catch { trouble = .unread }
    guard !Task.isCancelled else { return nil }
    switch (readings.first { $0.id == id }?.state ?? .awaited, trouble) {
    case (.awaited, _), (_, nil): letGo(id)
    case (_, .words(let words)):
      letGo(id)
      problem = words
    case (_, .unread): change(id, to: .late)
    }
    return trouble
  }

  private func take(_ file: PickedFile, as id: PickedReading.ID) async throws {
    let ready = await Preparation.of(file) { [workspace] in
      try await workspace.viewerCopy($0, named: $1)
    }
    guard ready.isPicture || !file.isPhoto else { throw PickedItem.Unreadable() }
    let whole = PickedFile(data: file.data, name: file.name, type: ready.type)
    let block: AttachmentBlock
    if let copy = ready.copy {
      block = try await keep(copy)
      // One that is too large to be sent goes as its copy, and there is nothing to choose.
      if file.data.count <= Workspace.largestFile, file.data != copy.data {
        try await know(
          PickedOriginal(
            original: try await keep(whole), copy: block, hasPlace: ready.hasPlace,
            isUnsure: ready.isUnsure, hasNotes: ready.hasNotes))
      }
    } else {
      block = try await keep(whole)
      if ready.hasPlace || ready.hasNotes {
        try await know(
          PickedOriginal(
            original: block, copy: nil, hasPlace: ready.hasPlace, isUnsure: ready.isUnsure,
            hasNotes: ready.hasNotes))
      }
    }
    if Task.isCancelled {
      forgetFiles([block])
      throw CancellationError()
    }
    // In one step for whoever looks: it waits no longer, and it is there.
    end(id)
    try await add(block)
    if file.isLive { leftOut = "The moving part of a live photo is not sent." }
  }

  /// The owner means this place in the picture. Of a computer it stays known which one it shows.
  func mark(_ place: CGPoint, at index: Int) {
    guard attachments.indices.contains(index) else { return }
    var files = attachments
    files[index].point = PicturePoint(
      x: place.x, y: place.y, computer: files[index].point?.computer)
    replaceFiles(files)
  }

  /// A still of a computer with the place that the owner means there. It goes when they send what they say of it.
  func point(at place: CGPoint, in still: Data, of computer: ComputerId) async throws {
    await hydrate()
    guard room > 0 else {
      problem = "One message takes \(Self.mostFiles) files at most."
      return
    }
    var block = try await keep(PickedFile(data: still, name: "Screen.jpg", type: .jpeg))
    block.point = PicturePoint(x: place.x, y: place.y, computer: computer)
    try await add(block)
  }

  private func keep(_ file: PickedFile) async throws -> AttachmentBlock {
    try await workspace.attach(
      file.data, name: file.name,
      mediaType: file.type.preferredMIMEType ?? "application/octet-stream")
  }

  private func know(_ picked: PickedOriginal) async throws {
    try await workspace.store.keepOriginal(picked)
    originals[picked.original.blob] = picked
    if let copy = picked.copy { originals[copy.blob] = picked }
  }

  private func change(_ id: PickedReading.ID, to state: PickedReading.State) {
    guard let at = readings.firstIndex(where: { $0.id == id }) else { return }
    readings[at].state = state
  }

  private func end(_ id: PickedReading.ID) {
    readings.removeAll { $0.id == id }
    works[id] = nil
  }

  /// It does not come, so nobody awaits it.
  private func letGo(_ id: PickedReading.ID) {
    guard readings.contains(where: { $0.id == id }) else { return }
    end(id)
    tellAwaited()
  }

  /// One more try for a file that did not come. The message goes on without it.
  func readAgain(_ id: PickedReading.ID) {
    guard let (item, old) = works[id] else { return }
    old.cancel()
    change(id, to: .again)
    Task { _ = await read(item, as: id) }
  }

  func stopReading(_ id: PickedReading.ID) {
    works[id]?.work.cancel()
    letGo(id)
  }

  /// The same file can be there twice, so it is its place that counts.
  func remove(at index: Int) {
    guard attachments.indices.contains(index) else { return }
    var files = attachments
    let gone = files.remove(at: index)
    replaceFiles(files)
    if files.isEmpty { leftOut = nil }
    forgetFiles([gone])
  }

  private func picked(at index: Int) -> PickedOriginal? {
    attachments.indices.contains(index) ? originals[attachments[index].blob] : nil
  }

  func hasOriginal(at index: Int) -> Bool { picked(at: index)?.copy != nil }

  func isOriginal(at index: Int) -> Bool {
    hasOriginal(at: index) && picked(at: index)?.original.blob == attachments[index].blob
  }

  /// The original of this one tells where it was taken.
  func hasPlace(at index: Int) -> Bool { picked(at: index)?.hasPlace == true }

  /// Nobody could look at whether it does.
  func isUnsure(at index: Int) -> Bool { picked(at: index)?.isUnsure == true }

  /// The original of this one names the camera or its owner.
  func hasNotes(at index: Int) -> Bool { picked(at: index)?.hasNotes == true }

  /// It tells so as it goes now.
  func goesWithPlace(at index: Int) -> Bool { hasPlace(at: index) && goesAsPicked(at: index) }
  func goesWithNotes(at index: Int) -> Bool { hasNotes(at: index) && goesAsPicked(at: index) }

  private func goesAsPicked(at index: Int) -> Bool {
    picked(at: index)?.original.blob == attachments[index].blob
  }

  /// As the owner picked it, with all that the camera noted.
  func send(original: Bool, at index: Int) {
    guard let both = picked(at: index), let copy = both.copy else { return }
    var files = attachments
    let point = files[index].point
    files[index] = original ? both.original : copy
    files[index].point = point
    replaceFiles(files)
  }

  /// The copies on this device that nothing names any more. What a message that waits names stays, and so does the
  /// other one of a picture and its copy.
  func forgetFiles(_ blocks: [AttachmentBlock]) {
    // One that is read now may be the same. What stays for its sake goes at the next start.
    guard readings.count(where: { $0.state != .late }) == 0 else { return }
    let still = Set(attachments.map(\.blob))
    var names: Set<Sha256> = []
    for block in blocks {
      let both = originals[block.blob].map { [$0.original.blob, $0.copy?.blob].compactMap(\.self) }
      let all = both ?? [block.blob]
      if still.isDisjoint(with: all) { names.formUnion(all) }
    }
    for name in names { originals[name] = nil }
    guard !names.isEmpty else { return }
    afterSaving { await $0.forget(Array(names)) }
  }
}
