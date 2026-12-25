#if DEBUG
  import Foundation
  import XinuProtocol

  /// What the invented bots can do, with every version. It keeps what the daemon keeps and reads no sentence.
  struct FakeTasks {
    private struct Version {
      let id: String
      let at: Millis
      let what: String
      /// Nil once it was removed.
      let note: TaskNote?
    }
    private var versions: [String: [Version]] = [:]
    private var count = 0

    private static func key(_ bot: Slug, _ name: Slug) -> String { "\(bot)/\(name)" }

    mutating func keep(_ note: TaskNote, _ what: String, at: Millis) -> String {
      put(note, note.bot, note.name, what, at)
    }

    private mutating func put(
      _ note: TaskNote?, _ bot: Slug, _ name: Slug, _ what: String, _ at: Millis
    ) -> String {
      count += 1
      let id = "change-\(count)"
      versions[Self.key(bot, name), default: []].append(
        Version(id: id, at: at, what: what, note: note))
      return id
    }

    func list(_ bot: Slug, line: (TaskNote) -> String) -> TaskList {
      let notes = versions.keys.sorted().compactMap { versions[$0]?.last?.note }
      return TaskList(
        bot: bot,
        tasks: notes.filter { $0.bot == bot }.map {
          TaskRow(
            name: $0.name, title: $0.title, when: $0.when, line: line($0), used: $0.used,
            madeBy: $0.madeBy == .owner ? .owner : .bot, space: "personal",
            lastUsedAt: $0.lastUsedAt)
        })
    }

    func note(_ bot: Slug, _ name: Slug) -> TaskNote? {
      guard let all = versions[Self.key(bot, name)], let now = all.last, var note = now.note else {
        return nil
      }
      note.version = now.id
      note.earlier = all.dropLast().reversed().filter { $0.note != nil }.map {
        TaskEarlier(version: $0.id, at: $0.at, by: .owner, what: $0.what)
      }
      return note
    }

    /// The four changes that a tap can make. Nil: there is nothing to change.
    mutating func change(
      _ bot: Slug, _ name: Slug, _ act: String, version: String?, line: String?, at: Millis
    ) -> TaskChangeAnswer? {
      guard let all = versions[Self.key(bot, name)], let now = all.last else { return nil }
      let next: TaskNote?
      let what: String
      switch act {
      case "undo":
        // Only the last change is taken back, as after a tap on the line under it.
        guard version == nil || version == now.id else { return nil }
        next = all.dropLast().last?.note
        what = "Brought back"
      case "bring-back":
        guard let found = all.first(where: { $0.id == version })?.note else { return nil }
        next = found
        what = "Brought back"
      case "lines":
        guard var note = now.note, let index = note.lines.firstIndex(where: { $0.id == line })
        else { return nil }
        what = "\(note.lines[index].text) removed"
        note.lines.remove(at: index)
        next = note
      default:
        guard now.note != nil else { return nil }
        next = nil
        what = "Removed"
      }
      let id = put(next, bot, name, what, at)
      return TaskChangeAnswer(version: id, gone: next == nil)
    }
  }
#endif
