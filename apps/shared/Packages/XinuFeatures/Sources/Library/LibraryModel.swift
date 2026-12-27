import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSync

@MainActor protocol LibraryHost: AnyObject, Sendable {
  func load<A: Decodable & Sendable>(_ path: String, as type: A.Type) async throws -> A
  func homeFile(_ path: String) async throws -> HomeFile
  func tasks(of bot: Slug) async throws -> TaskList
}

extension Workspace: LibraryHost {}

/// Results stay on this page and device. Never supplement a page with local thread history.
@MainActor @Observable
final class LibraryModel {
  enum Part: CaseIterable, Hashable, Sendable { case notes, abilities, tasks, files }

  @ObservationIgnored private let host: any LibraryHost
  @ObservationIgnored private var generation = 0
  @ObservationIgnored private var requests: [Part: Int] = [:]
  @ObservationIgnored private var cursors: [Part: Set<String>] = [:]
  @ObservationIgnored private var depth: [Part: Int] = [:]
  private(set) var search: LibrarySearch?
  private(set) var files: [LibraryDocument] = []
  private(set) var tasks: [LibraryTask] = []
  private(set) var notes: [LibraryNote] = []
  private(set) var abilities: [LibraryAbility] = []
  private(set) var next: [Part: String] = [:]
  private(set) var reading: Set<Part> = []
  private(set) var problems: [Part: String] = [:]

  init(host: any LibraryHost) { self.host = host }

  var isEmpty: Bool {
    files.isEmpty && tasks.isEmpty && notes.isEmpty && abilities.isEmpty
  }

  func clear() {
    requests = [:]
    search = nil
    files = []
    tasks = []
    notes = []
    abilities = []
    cursors = [:]
    depth = [:]
    next = [:]
    reading = []
    problems = [:]
  }

  /// The four answers arrive independently. A slow search through notes cannot hold up opening a file.
  func read(_ question: LibrarySearch, keepingPages: Bool = false) async {
    guard !Task.isCancelled else { return }
    search = question
    await start(Set(Part.allCases), question, keepingPages: keepingPages)
  }

  /// A purge can remove or reword any of the four kinds of result. Other events leave unrelated pages intact.
  func refresh(
    from before: News.Library, to now: News.Library,
    thread: (ThreadId) -> ThreadRecord? = { _ in nil }
  ) async {
    guard let search, !Task.isCancelled else { return }
    if before.purges != now.purges { return await read(search) }
    if before.access != now.access { return await read(search, keepingPages: true) }
    var changed: Set<Part> = []
    if before.notesByFolder[search.folder] != now.notesByFolder[search.folder] {
      changed.insert(.notes)
    }
    let filesChanged = now.filesChanged(since: before) { id in
      guard let talk = thread(id) else { return true }
      return search.bot == talk.bot || search.space == talk.space
    }
    if filesChanged { changed.insert(.files) }
    switch search.scope {
    case .bot(let bot):
      if before.tasksByBot[bot] != now.tasksByBot[bot] { changed.insert(.tasks) }
    case .space(let space, _):
      if before.tasksBySpace[space] != now.tasksBySpace[space] { changed.insert(.tasks) }
    }
    if search.bots.contains(where: { before.abilitiesByBot[$0] != now.abilitiesByBot[$0] }) {
      changed.insert(.abilities)
    }
    guard !changed.isEmpty else { return }
    await start(changed, search, keepingPages: true)
  }

  private func start(_ parts: Set<Part>, _ question: LibrarySearch, keepingPages: Bool)
    async
  {
    generation += 1
    let request = generation
    for part in parts {
      requests[part] = request
      reading.insert(part)
      next[part] = nil
      cursors[part] = nil
      problems[part] = nil
      if keepingPages && (part == .files || part == .tasks) { continue }
      depth[part] = nil
      switch part {
      case .files: files = []
      case .tasks: tasks = []
      case .abilities: abilities = []
      case .notes: notes = []
      }
    }
    await withTaskGroup(of: Void.self) { group in
      for part in parts {
        group.addTask { await self.load(part, question, request) }
      }
    }
  }

  func more(_ part: Part) async {
    guard let search, let request = requests[part], !reading.contains(part),
      next[part] != nil || problems[part] != nil
    else {
      return
    }
    if problems[part] == nil { depth[part, default: 1] += 1 }
    reading.insert(part)
    problems[part] = nil
    await load(part, search, request)
  }

  func refresh() async {
    if let search { await read(search) }
  }

  private func check(_ part: Part, _ request: Int) throws {
    guard request == requests[part], !Task.isCancelled else { throw CancellationError() }
  }

  private func load(_ part: Part, _ question: LibrarySearch, _ request: Int) async {
    defer { if request == requests[part] { reading.remove(part) } }
    do {
      try check(part, request)
      switch part {
      case .files:
        let rows = try await readPages(part, request, current: files) { after in
          let page = try await host.load(question.files(after: after), as: LibraryFilesPage.self)
          let items = page.files.compactMap { row -> LibraryDocument? in
            if let bot = question.bot, row.bot != bot { return nil }
            if let space = question.space, row.space != space { return nil }
            return LibraryDocument(record: row)
          }
          return (items, page.next)
        }
        try check(part, request)
        files = rows
      case .tasks:
        let rows = try await readPages(part, request, current: tasks) { after in
          let page = try await host.load(question.tasks(after: after), as: TasksPage.self)
          let items = page.tasks.map { LibraryTask(record: $0) }.filter { question.includes($0) }
          return (items, page.next)
        }
        try check(part, request)
        tasks = rows
      case .notes: try await readNotes(question, request)
      case .abilities: try await readAbilities(question, request)
      }
    } catch {
      guard request == requests[part], !Task.isCancelled else { return }
      // On a failed revalidation the old rows may no longer be visible to this device.
      if next[part] == nil {
        if part == .files { files = [] }
        if part == .tasks { tasks = [] }
      }
      problems[part] = Words.problem(error)
    }
  }

  /// Rebuild from the top on a live change. Publish once so expanded rows keep their identity.
  private func readPages<Row: Identifiable>(
    _ part: Part, _ request: Int, current: [Row],
    fetch: @MainActor (String?) async throws -> ([Row], String?)
  ) async throws -> [Row] {
    var after = next[part]
    var pages = cursors[part] ?? []
    var rows = after == nil ? [] : current
    let before = rows.count
    var seen = Set(rows.map(\.id))
    repeat {
      let (items, cursor) = try await fetch(after)
      try check(part, request)
      for item in items where seen.insert(item.id).inserted { rows.append(item) }
      after = cursor
      guard let after else { break }
      guard pages.insert(after).inserted else { throw DaemonError.unreadable }
      // Tasks are filtered here. Read past pages without a new match.
    } while pages.count < (depth[part] ?? 1) || (part == .tasks && rows.count == before)
    depth[part] = pages.count + (after == nil ? 1 : 0)
    cursors[part] = pages
    next[part] = after
    return rows
  }

  private func readNotes(_ question: LibrarySearch, _ request: Int) async throws {
    let folder = try await host.homeFile(question.folder)
    try check(.notes, request)
    guard folder.path == question.folder else { throw DaemonError.unreadable }
    notes = []
    var paths = Set<String>()
    for entry in folder.files ?? [] {
      guard let note = LibraryNote(entry, in: question.folder), paths.insert(note.id).inserted
      else {
        continue
      }
      if question.matches(note.title, note.filename) {
        notes.append(note)
      } else {
        // Only a search needs a note's contents. Read one at a time and keep just the path and title.
        do {
          let file = try await host.homeFile(note.id)
          try check(.notes, request)
          guard file.path == note.id else { throw DaemonError.unreadable }
          if question.matches(file.text) { notes.append(note) }
        } catch {
          try check(.notes, request)
          problems[.notes] = Words.problem(error)
        }
      }
    }
  }

  private func readAbilities(_ question: LibrarySearch, _ request: Int) async throws {
    abilities = []
    var seen = Set<String>()
    for bot in question.bots {
      do {
        let list = try await host.tasks(of: bot)
        try check(.abilities, request)
        guard list.bot == bot else { throw DaemonError.unreadable }
        for row in list.tasks {
          if let space = question.space, row.space != space { continue }
          let item = LibraryAbility(bot: bot, row: row)
          if question.includes(item), seen.insert(item.id).inserted {
            abilities.append(item)
          }
        }
      } catch {
        try check(.abilities, request)
        // One bot that has gone away must not hide what the others can do.
        problems[.abilities] = Words.problem(error)
      }
    }
  }
}
