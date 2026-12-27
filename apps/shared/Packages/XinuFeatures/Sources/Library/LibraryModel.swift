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
  @ObservationIgnored private var filePages = 1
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
    next = [:]
    reading = []
    problems = [:]
  }

  /// The four answers arrive independently. A slow search through notes cannot hold up opening a file.
  func read(_ question: LibrarySearch) async {
    guard !Task.isCancelled else { return }
    search = question
    await start(Set(Part.allCases), question)
  }

  /// A purge can remove or reword any of the four kinds of result. Other events leave unrelated pages intact.
  func refresh(
    from before: News.Library, to now: News.Library,
    thread: (ThreadId) -> ThreadRecord? = { _ in nil }
  ) async {
    guard let search, !Task.isCancelled else { return }
    if before.purges != now.purges { return await read(search) }
    var changed: Set<Part> = []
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
    await start(changed, search, keepingFilePages: true)
  }

  private func start(_ parts: Set<Part>, _ question: LibrarySearch, keepingFilePages: Bool = false)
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
      switch part {
      case .files:
        if !keepingFilePages {
          files = []
          filePages = 1
        }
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
    if part == .files, problems[part] == nil { filePages += 1 }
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
      case .files: try await readFiles(question, request)
      case .tasks:
        // This route has no text filter. Keep going past pages with no matches.
        let before = tasks.count
        var seen = Set(tasks.map(\.id))
        repeat {
          let page = try await host.load(question.tasks(after: next[part]), as: TasksPage.self)
          try check(part, request)
          try advance(part, to: page.next)
          for row in page.tasks {
            let task = LibraryTask(record: row)
            if question.includes(task), seen.insert(task.id).inserted { tasks.append(task) }
          }
        } while tasks.count == before && next[part] != nil
      case .notes: try await readNotes(question, request)
      case .abilities: try await readAbilities(question, request)
      }
    } catch {
      guard request == requests[part], !Task.isCancelled else { return }
      // A failed revalidation cannot vouch for files the owner may have let go.
      if part == .files, next[part] == nil { files = [] }
      problems[part] = Words.problem(error)
    }
  }

  /// File events need not identify the bot or space. Revalidate the requested depth from the
  /// top, keeping the current rows visible until all replacement pages are ready.
  private func readFiles(_ question: LibrarySearch, _ request: Int) async throws {
    var after = next[.files]
    var pages = cursors[.files] ?? []
    var rows = after == nil ? [] : files
    var seen = Set(rows.map(\.id))
    repeat {
      let page = try await host.load(question.files(after: after), as: LibraryFilesPage.self)
      try check(.files, request)
      for row in page.files {
        if let bot = question.bot, row.bot != bot { continue }
        if let space = question.space, row.space != space { continue }
        let item = LibraryDocument(record: row)
        if seen.insert(item.id).inserted { rows.append(item) }
      }
      after = page.next
      guard let after else { break }
      guard pages.insert(after).inserted else { throw DaemonError.unreadable }
    } while pages.count < filePages
    filePages = pages.count + (after == nil ? 1 : 0)
    cursors[.files] = pages
    next[.files] = after
    files = rows
  }

  private func advance(_ part: Part, to cursor: String?) throws {
    if let cursor, !cursors[part, default: []].insert(cursor).inserted {
      throw DaemonError.unreadable
    }
    next[part] = cursor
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
          if question.matches(row.title, row.line, row.when, row.name),
            seen.insert(item.id).inserted
          {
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
