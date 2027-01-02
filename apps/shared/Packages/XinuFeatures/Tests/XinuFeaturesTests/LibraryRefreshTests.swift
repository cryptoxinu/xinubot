import Testing
import XinuDemo
import XinuProtocol
import XinuStore

@testable import XinuFeatures
@testable import XinuSync

@MainActor @Suite struct LibraryRefreshTests {
  private func file(_ name: String) -> LibraryFile {
    LibraryFile(
      blob: String(repeating: "a", count: 64), name: name, mediaType: "text/plain", size: 24,
      threadId: "thr_atlas", bot: "atlas", space: "work", createdAt: 1)
  }

  private func task(_ id: TaskId, from: Slug, to: Slug, in space: Slug) -> TaskRecord {
    TaskRecord(
      id: id, space: space, title: "Check the route", body: [:], state: .open, origin: .agent,
      mode: .readOnly, fromBot: from, toBot: to, createdAt: 1)
  }

  private func attachment(in thread: ThreadId) -> EventFrame {
    let row = file("map.txt")
    let block = AttachmentBlock(
      blob: row.blob, name: row.name, mediaType: row.mediaType, size: row.size)
    return EventFrame(
      seq: 1, threadId: thread, at: 1,
      payload: .messageBlock(
        MessageBlockDone(messageId: "msg_map", blockIndex: 0, block: .attachment(block))))
  }

  @Test func unrelatedTasksLeaveBothPagesAndTheirCursorAlone() async throws {
    for question in [LibrarySearch(.bot("atlas")), LibrarySearch(.space("work", bots: ["atlas"]))] {
      let host = LibraryFixture()
      let model = LibraryModel(host: host)
      let news = News()
      let first = task("tsk_first", from: "atlas", to: "elm", in: "work")
      let second = task("tsk_second", from: "elm", to: "atlas", in: "work")
      let other = task("tsk_other", from: "fern", to: "elm", in: "home")
      try host.answer(question.tasks(after: nil), TasksPage(tasks: [first], next: "older"))
      try host.answer(question.tasks(after: "older"), TasksPage(tasks: [second], next: "last"))
      await model.read(question)
      await model.more(.tasks)
      let loaded = host.loaded
      let before = news.library
      news.take([EventFrame(seq: 1, at: 1, payload: .taskChanged(TaskChanged(task: other)))])
      await model.refresh(from: before, to: news.library)
      #expect(host.loaded == loaded)
      #expect(model.tasks.map(\.record) == [first, second])
      #expect(model.next[.tasks] == "last")

      // SwiftUI may observe several changes together. A later unrelated one must not mask the first.
      let middle = news.library
      var done = second
      done.state = .done
      try host.answer(question.tasks(after: nil), TasksPage(tasks: [first], next: "changed"))
      try host.answer(question.tasks(after: "changed"), TasksPage(tasks: [done], next: "more"))
      host.beforeReturning[question.tasks(after: "changed")] = {
        #expect(model.tasks.map(\.record) == [first, second])
      }
      news.take([
        EventFrame(seq: 2, at: 2, payload: .taskChanged(TaskChanged(task: done))),
        EventFrame(seq: 3, at: 3, payload: .taskChanged(TaskChanged(task: other))),
      ])
      await model.refresh(from: middle, to: news.library)
      #expect(model.tasks.map(\.record) == [first, done])
      #expect(model.next[.tasks] == "more")
      try host.answer(question.tasks(after: "more"), TasksPage(tasks: [done]))
      await model.more(.tasks)
      #expect(model.tasks.map(\.record) == [first, done])
      #expect(model.next[.tasks] == nil)
    }
  }

  @Test func failedTaskRevalidationRetriesTheWholeFilteredDepth() async throws {
    let host = LibraryFixture()
    let model = LibraryModel(host: host)
    let news = News()
    let question = LibrarySearch(.bot("atlas"), words: "route")
    let first = task("tsk_first", from: "atlas", to: "elm", in: "work")
    let second = task("tsk_second", from: "elm", to: "atlas", in: "work")
    var skipped = task("tsk_other", from: "atlas", to: "fern", in: "work")
    skipped.title = "Find a train"
    let older = question.tasks(after: "older")
    try host.answer(question.tasks(after: nil), TasksPage(tasks: [first], next: "skip"))
    try host.answer(question.tasks(after: "skip"), TasksPage(tasks: [skipped], next: "older"))
    try host.answer(older, TasksPage(tasks: [second], next: "last"))
    await model.read(question)
    await model.more(.tasks)
    #expect(model.tasks.map(\.record) == [first, second])

    let before = news.library
    host.beforeReturning[older] = { throw DaemonError.down }
    news.take([EventFrame(seq: 1, at: 1, payload: .taskChanged(TaskChanged(task: first)))])
    await model.refresh(from: before, to: news.library)
    #expect(model.tasks.isEmpty && model.problems[.tasks] != nil && model.next[.tasks] == nil)
    await model.more(.tasks)
    #expect(model.problems.isEmpty)
    #expect(model.tasks.map(\.record) == [first, second])
    #expect(model.next[.tasks] == "last")
  }

  @Test func homeEditsRefreshOnlyTheChosenNotesAndGrantsRecheckBothPages() async throws {
    for question in [LibrarySearch(.bot("atlas")), LibrarySearch(.space("work", bots: ["atlas"]))] {
      let host = LibraryFixture()
      let model = LibraryModel(host: host)
      let news = News()
      let first = task("tsk_first", from: "atlas", to: "elm", in: "work")
      let second = task("tsk_second", from: "elm", to: "atlas", in: "work")
      try host.answer(question.tasks(after: nil), TasksPage(tasks: [first], next: "older"))
      try host.answer(question.tasks(after: "older"), TasksPage(tasks: [second], next: "last"))
      try host.answer(
        question.files(after: nil), LibraryFilesPage(files: [file("a")], next: "older"))
      try host.answer(
        question.files(after: "older"), LibraryFilesPage(files: [file("b")], next: "last"))
      await model.read(question)
      await model.more(.files)
      await model.more(.tasks)
      let loaded = host.loaded
      let before = news.library
      let other = HomeChanged(bot: "fern", path: "bots/fern/notes/trains.md", commit: "other")
      news.take([EventFrame(seq: 1, at: 1, payload: .homeChanged(other))])
      await model.refresh(from: before, to: news.library)
      #expect(news.rules == 1)
      #expect(host.home == [question.folder])
      let path = question.folder + "/route.md"
      host.entries = [path]
      let edit = HomeChanged(bot: question.bot, path: path, commit: "edit")
      news.take([
        EventFrame(seq: 2, at: 2, payload: .homeChanged(edit)),
        EventFrame(seq: 3, at: 3, payload: .homeChanged(other)),
      ])
      await model.refresh(from: before, to: news.library)
      #expect(model.notes.map(\.id) == [path])
      #expect(host.loaded == loaded)
      #expect(model.next == [.tasks: "last", .files: "last"])

      let middle = news.library
      try host.answer(question.files(after: "older"), LibraryFilesPage(files: []))
      try host.answer(question.tasks(after: "older"), TasksPage(tasks: []))
      let grant = GrantChanged(grantId: "grt_route", state: .revoked, uses: 0, notAfter: 1)
      news.take([EventFrame(seq: 4, at: 4, payload: .grantChanged(grant))])
      await model.refresh(from: middle, to: news.library)
      #expect(host.loaded.count == loaded.count + 4)
      #expect(model.files.map(\.record.name) == ["a"])
      #expect(model.tasks.map(\.record) == [first])
      #expect(model.next.isEmpty)
    }
  }

  @Test func vouchingForADeviceRevealsEarlierAttachments() async throws {
    let host = LibraryFixture()
    let model = LibraryModel(host: host)
    let news = News()
    let question = LibrarySearch(.bot("atlas"))
    await model.read(question)
    let before = news.library
    let device = DeviceRecord(
      id: "dev_new", name: "Mac", kind: .mac, state: .enrolled, canApprove: false,
      hostInstalled: false, presence: .active)
    try host.answer(question.files(after: nil), LibraryFilesPage(files: [file("map")]))
    news.take([
      EventFrame(
        seq: 1, at: 1, payload: .deviceChanged(DeviceChanged(device: device, change: .vouched)))
    ])
    await model.refresh(from: before, to: news.library)
    #expect(model.files.map(\.record.name) == ["map"])
    #expect(host.loaded.filter { $0 == question.tasks(after: nil) }.count == 1)
    #expect(host.home == [question.folder])
    #expect(news.devices == 1)
  }

  @Test func archivingTheSelectedBotClearsEvenItsOnlyAbilityMatch() async throws {
    let (demo, workspace) = try await open(.empty)
    defer { withExtendedLifetime(demo) {} }
    let roster = RosterModel(workspace: workspace)
    var content = RosterContent()
    content.bots = [
      BotRecord(slug: "atlas", name: "Atlas", state: .active, primary: false, spaces: ["work"])
    ]
    roster.take(content)
    let selection = LibrarySelection(bot: "atlas", roster: roster)
    selection.words = "ticket"
    let host = LibraryFixture()
    host.taught["atlas"] = [
      TaskRow(
        name: "fares", title: "Ticket prices", when: "Daily", line: "Compare trains",
        used: 1, madeBy: .owner, space: "work")
    ]
    let model = LibraryModel(host: host)
    let active = LibraryPage.Request(selection: selection, roster: roster)
    await model.read(active.search)
    #expect(model.abilities.map(\.id) == ["atlas/fares"])
    let other = HomeChanged(bot: "fern", path: "bots/fern/notes/trains.md", commit: "other")
    workspace.news.take([EventFrame(seq: 1, at: 1, payload: .homeChanged(other))])
    #expect(LibraryPage.Request(selection: selection, roster: roster) == active)
    let loaded = host.loaded
    content.bots[0].state = .archived
    roster.take(content)
    let archived = LibraryPage.Request(selection: selection, roster: roster)
    #expect(active != archived)
    await archived.read(into: model)
    #expect(model.isEmpty && model.search == nil)
    #expect(model.next.isEmpty && model.problems.isEmpty && model.reading.isEmpty)
    #expect(host.loaded == loaded)
  }

  @Test func anotherTalkCannotCollapseTheFilesBeingRead() async throws {
    let host = LibraryFixture()
    let model = LibraryModel(host: host)
    let news = News()
    let question = LibrarySearch(.bot("atlas"))
    let first = file("first.txt")
    let second = file("second.txt")
    try host.answer(question.files(after: nil), LibraryFilesPage(files: [first], next: "older"))
    try host.answer(
      question.files(after: "older"), LibraryFilesPage(files: [second], next: "last"))
    await model.read(question)
    await model.more(.files)
    let fern = ThreadRecord(
      id: "thr_fern", bot: "fern", space: "home", title: "Shopping", sessionNo: 1,
      labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []), createdAt: 1
    )
    let loaded = host.loaded
    let before = news.library
    news.take([attachment(in: fern.id)])
    await model.refresh(from: before, to: news.library) { $0 == fern.id ? fern : nil }
    #expect(host.loaded == loaded)
    #expect(model.files.map(\.record) == [first, second])
    #expect(model.next[.files] == "last")

    // The roster may not have caught up yet. Recheck the entire depth and keep the old
    // results visible while the last page is being read.
    let middle = news.library
    news.take([attachment(in: "thr_new"), attachment(in: fern.id)])
    host.beforeReturning[question.files(after: "older")] = {
      #expect(model.files.map(\.record) == [first, second])
    }
    await model.refresh(from: middle, to: news.library) { $0 == fern.id ? fern : nil }
    #expect(host.loaded.count == loaded.count + 2)
    #expect(model.files.map(\.record) == [first, second])
    #expect(model.next[.files] == "last")
    try host.answer(question.files(after: "last"), LibraryFilesPage(files: [file("last.txt")]))
    await model.more(.files)
    #expect(model.files.map(\.record.name) == ["first.txt", "second.txt", "last.txt"])
  }

  @Test func backupAloneCanRemoveAnUnmarkedFileOnALaterPage() async throws {
    let host = LibraryFixture()
    let model = LibraryModel(host: host)
    let news = News()
    let question = LibrarySearch(.space("work", bots: ["atlas"]))
    var kept = file("keep.txt")
    kept.blob = String(repeating: "b", count: 64)
    let lost = file("lost.txt")
    let older = question.files(after: "older")
    try host.answer(question.files(after: nil), LibraryFilesPage(files: [kept], next: "older"))
    try host.answer(older, LibraryFilesPage(files: [lost], next: "last"))
    await model.read(question)
    await model.more(.files)
    #expect(model.files.map(\.record) == [kept, lost])
    let before = news.library
    news.take([
      EventFrame(
        seq: 1, at: 1, payload: .healthChanged(HealthChanged(component: "backup", state: "ok")))
    ])
    #expect(news.library == before)
    // The daemon recorded the lost digest but could not rewrite the message. No block or
    // card event follows, and the first page has not changed.
    try host.answer(older, LibraryFilesPage(files: []))
    news.take([
      EventFrame(
        seq: 2, at: 2,
        payload: .healthChanged(HealthChanged(component: "library_files", state: "ok")))
    ])
    #expect(news.health == 1)
    await model.refresh(from: before, to: news.library)
    #expect(model.files.map(\.record) == [kept])
    #expect(model.next[.files] == nil)
    #expect(host.loaded.filter { $0 == question.tasks(after: nil) }.count == 1)
    #expect(host.home == [question.folder])
  }

  @Test func aLatePageCannotRestoreALostFileWhenRevalidationFails() async throws {
    let host = LibraryFixture()
    let model = LibraryModel(host: host)
    let news = News()
    let question = LibrarySearch(.bot("atlas"))
    let first = question.files(after: nil)
    let older = question.files(after: "older")
    try host.answer(first, LibraryFilesPage(files: [file("lost.txt")], next: "older"))
    try host.answer(older, LibraryFilesPage(files: [file("another-copy.txt")]))
    await model.read(question)
    host.beforeReturning[older] = {
      let before = news.library
      news.take([
        EventFrame(
          seq: 1, at: 1,
          payload: .healthChanged(HealthChanged(component: "library_files", state: "ok")))
      ])
      host.beforeReturning[first] = { throw DaemonError.down }
      await model.refresh(from: before, to: news.library)
    }
    await model.more(.files)
    #expect(model.files.isEmpty)
    #expect(model.problems[.files] != nil)
    try host.answer(first, LibraryFilesPage(files: []))
    await model.more(.files)
    #expect(model.files.isEmpty && model.problems.isEmpty && model.next.isEmpty)
  }
}
