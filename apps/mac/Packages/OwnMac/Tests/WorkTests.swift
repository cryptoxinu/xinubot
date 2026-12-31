import Darwin
import Foundation
import HelperTestSupport
import HostLine
import Synchronization
import Testing

@testable import GuestCore
@testable import MacCore
@testable import OwnMac

let project = "dpr_" + String(repeating: "A", count: 26)
let otherProject = "dpr_" + String(repeating: "B", count: 26)
func jobId(_ number: Int) -> String {
  "djb_" + String(repeating: "0", count: 25) + "\(number)"
}

/// The folder of the account, by the path that the sandbox judges.
private func realPath(_ url: URL) throws -> String {
  let path = try #require(realpath(url.path(percentEncoded: false), nil))
  defer { free(path) }
  return String(cString: path)
}

@Suite("work.words") struct WorkWordsTests {
  @Test("the value of the work is another one than that of the desktop, and as well made")
  func values() {
    let desk = DeskValue.new()
    let work = WorkValue.of(desk)
    #expect(work != desk && DeskValue.isOne(work) && WorkValue.of(desk) == work)
    #expect(WorkValue.of(DeskValue.new()) != work)
  }

  @Test("only what the daemon makes is an id, as each names a folder")
  func ids() {
    #expect(WorkId.isProject(project) && WorkId.isJob(jobId(1)))
    for bad in [
      "", "dpr_", project.lowercased(), project + "A", "../" + project, jobId(1),
      "dpr_" + String(repeating: "/", count: 26),
    ] { #expect(!WorkId.isProject(bad), "\(bad)") }
  }

  @Test("an answer that holds more than was asked for is none")
  func answers() {
    let look = InsideAsk.work(.look(job: jobId(1), from: 0, most: 3))
    func seen(_ seen: WorkSeen) -> Bool { InsideSays.work(.seen(seen)).isAnswer(to: look) }
    #expect(seen(WorkSeen(state: .running, bytes: 9, piece: Data(count: 3))))
    #expect(!seen(WorkSeen(state: .running, bytes: 9, piece: Data(count: 4))))
    #expect(!seen(WorkSeen(state: .over, exitCode: 256)))
    #expect(!seen(WorkSeen(state: .over, left: Array(repeating: "x", count: 21))))
    #expect(!seen(WorkSeen(state: .running, bytes: -1)))
    let begin = InsideAsk.work(.begin(jobs: [jobId(1)], projects: []))
    #expect(InsideSays.work(.ready(isClosed: true, jobs: [jobId(1)])).isAnswer(to: begin))
    #expect(!InsideSays.work(.ready(isClosed: true, jobs: [jobId(2)])).isAnswer(to: begin))
    #expect(!InsideSays.done.isAnswer(to: begin))
  }
}

@Suite("relay.by_account", .timeLimit(.minutes(1))) struct WorkRelayTests {
  @Test("a program of the work goes out with its own credential or not at all")
  func head() throws {
    func asked(_ lines: String) -> String? {
      ProxyHead.authorised(Data("CONNECT a.example:443 HTTP/1.1\r\n\(lines)\r\n".utf8), by: nil)
        .map { String(decoding: $0, as: UTF8.self) }
    }
    #expect(
      asked("Proxy-Authorization: Basic eDp4\r\n")
        == "CONNECT a.example:443 HTTP/1.1\r\nProxy-Authorization: Basic eDp4\r\n\r\n")
    #expect(asked("Host: a.example\r\n") == nil)
    let twice = "Proxy-Authorization: Basic eDp4\r\nproxy-authorization: Basic eTp5\r\n"
    #expect(asked(twice) == nil, "it could be read two ways")
  }

  @Test("without one nothing of it reaches the proxy")
  func relay() throws {
    let proxy = try Listening()
    let relay = Relay(way: proxy.path, credential: nil)
    let ends = pair()
    relay.serve(ends.host)
    say("CONNECT a.example:443 HTTP/1.1\r\n\r\n", to: ends.guest)
    #expect(everything(from: ends.guest) == "")
    close(ends.guest)
    #expect(proxy.next(within: 0) == nil)
  }

  @Test("the way of the desktop turns away whoever is not to use it, before the host is called")
  func passage() async throws {
    let calls = Mutex(0)
    let passage = Passage(
      isFor: { _ in false },
      host: {
        calls.withLock { $0 += 1 }
        return nil
      })
    let port = try #require(passage.stand(at: 0))
    #expect(await aside { !Passage.ask(port: port) })
    #expect(calls.withLock { $0 } == 0)
  }

  @Test("whose end a connection is stands in the list of macOS, and nobody is not somebody else")
  func owner() async throws {
    let asked = Mutex<[Bool]>([])
    let passage = Passage(
      isFor: { port in
        asked.withLock {
          $0 = [
            LoopbackOwner.isOther(than: getuid(), port: port),
            LoopbackOwner.isOther(than: getuid() + 1, port: port),
          ]
        }
        return false
      }, host: { nil })
    let port = try #require(passage.stand(at: 0))
    _ = await aside { Passage.ask(port: port) }
    #expect(asked.withLock { $0 } == [false, true])
    #expect(!LoopbackOwner.isOther(than: getuid(), port: 1))
  }
}

@Suite("shell.guest_in_out") struct WorkPlaceTests {
  private let scratch: Scratch
  private let place: WorkPlace
  init() throws {
    scratch = try Scratch()
    place = WorkPlace(root: try realPath(scratch.url))
    try place.lay(project)
  }
  private func out(_ name: String) -> String { "\(place.folder(project))/out/\(name)" }
  private func fault(_ work: () throws -> Void) -> DeskFault? {
    do { try work() } catch { return error as? DeskFault }
    return nil
  }

  @Test("out comes a plain file by its name, and never what a link leads to")
  func reads() throws {
    try Data("mine".utf8).write(to: URL(filePath: out("a.txt")))
    try Data("secret".utf8).write(to: URL(filePath: "\(place.root)/secret"))
    symlink("\(place.root)/secret", out("link"))
    link("\(place.root)/secret", out("second"))
    mkdir(out("folder"), 0o700)
    mkfifo(out("pipe"), 0o600)
    let file = try place.reading(project, "a.txt")
    #expect(try file.next().data == Data("mine".utf8))
    #expect(try file.next().isLast)
    for name in ["link", "second", "folder", "pipe", "../in/x", "..", ".hidden", "", "a\nb"] {
      #expect(fault { _ = try place.reading(project, name) } == .invalid, "\(name)")
    }
    #expect(fault { _ = try place.reading(project, "none") } == .notFound)
    let kinds = try place.files(of: project).map { "\($0.name) \($0.kind.rawValue)" }
    #expect(kinds == ["a.txt file", "folder folder", "link link", "pipe other", "second file"])
  }

  @Test("a program that puts a link in the place of its folder gets nothing from elsewhere")
  func folderIsALink() throws {
    try FileManager.default.removeItem(atPath: "\(place.folder(project))/out")
    symlink("/private/etc", "\(place.folder(project))/out")
    #expect(try place.files(of: project).isEmpty)
    #expect(fault { _ = try place.reading(project, "hosts") } != nil)
    #expect(fault { try place.lay(project) } == .failed)
  }

  @Test("in goes a file once it is whole, and before that nothing of it is there")
  func lays() throws {
    let data = Data("one two".utf8)
    let sha256 = String(repeating: "0", count: 64)
    let wrong = try place.laying(project, "b", bytes: 7, sha256: sha256, isProgram: false)
    #expect(fault { try wrong.add(data, isLast: true) } == .invalid)
    let long = try place.laying(project, "b", bytes: 3, sha256: sha256, isProgram: false)
    #expect(fault { try long.add(data, isLast: false) } == .invalid)
    let folder = "\(place.folder(project))/in"
    #expect(!FileManager.default.fileExists(atPath: "\(folder)/b"))
    let empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    let program = try place.laying(project, "codex", bytes: 0, sha256: empty, isProgram: true)
    try program.add(Data(), isLast: true)
    let about = try FileManager.default.attributesOfItem(atPath: "\(place.programs)/codex")
    #expect(about[.posixPermissions] as? Int == 0o500, "no job can change it")
  }

  @Test("the folder of a project that nobody names any more goes")
  func keeps() async throws {
    try place.lay(otherProject)
    place.keep([project])
    let there = try FileManager.default.contentsOfDirectory(atPath: "\(place.root)/projects")
    #expect(there == [project])
  }
}

/// The programs of a test, in the real walls of macOS. They belong to whoever runs the test, so nothing but their own
/// sessions is ever touched.
private final class JobsLab: Sendable {
  let scratch: Scratch
  let place: WorkPlace
  let jobs: WorkJobs
  private let door: Passage
  private let openPort: UInt16?

  init(_ limits: WorkJobs.Limits = .init(), way: UInt16? = nil) throws {
    scratch = try Scratch()
    place = WorkPlace(root: try realPath(scratch.url))
    jobs = WorkJobs(place: place, clock: SystemClock(), isOwn: false, way: way, limits: limits)
    door = Passage { nil }
    openPort = door.stand(at: 0)
  }

  /// At a port that is closed to jobs. Whether somebody listens there or not, nobody may get to it.
  func begin(_ named: [String] = [], port: UInt16 = 3128) async -> WorkSays {
    await jobs.begin(named, [project, otherProject], other: port)
  }
  var reachable: UInt16 { openPort ?? 0 }

  func start(
    _ number: Int, _ command: String, in folder: String = project, seconds: Int = 60,
    talks: Bool = false, disk: Int = 1 << 30, way: ProxyCredential? = nil
  ) async throws {
    try await jobs.start(
      WorkOrder(
        job: jobId(number), project: folder,
        argv: ["/bin/bash", "--noprofile", "--norc", "-c", command], way: way, talks: talks,
        seconds: seconds, diskBytes: disk))
  }
  /// The first job.
  func start(
    _ command: String, seconds: Int = 60, talks: Bool = false, way: ProxyCredential? = nil
  ) async throws {
    try await start(1, command, seconds: seconds, talks: talks, way: way)
  }
  func look(_ number: Int = 1) async -> (seen: WorkSeen, text: String) {
    let seen = await jobs.look(jobId(number), from: 0, most: 64 * 1024)
    return (seen, String(decoding: seen.piece, as: UTF8.self))
  }
  func over(_ number: Int = 1) async -> (seen: WorkSeen, text: String) {
    while !Task.isCancelled {
      let now = await look(number)
      if now.seen.state != .running { return now }
      try? await Task.sleep(for: .milliseconds(50))
    }
    return await look(number)
  }
  func writes(_ text: String, _ number: Int = 1) async {
    while !Task.isCancelled, await !look(number).text.contains(text) {
      try? await Task.sleep(for: .milliseconds(20))
    }
  }
  /// What a test has left ends with it.
  func close() async { _ = await jobs.begin([], [], other: 3128) }
}

@Suite("shell.guest_limits", .timeLimit(.minutes(2))) struct WorkJobsTests {
  private func alive(_ text: String) -> Bool {
    let pid = pid_t(text.trimmingCharacters(in: .whitespacesAndNewlines))
    return pid.map { WorkProcesses.find($0) != nil } ?? true
  }

  @Test("a program says its words and its exit code, and what it leaves running ends and is named")
  func runs() async throws {
    let lab = try JobsLab()
    #expect(await lab.begin() == .work(isClosed: true))
    try await lab.start("echo out; echo err >&2; /bin/sleep 300 & echo $!; exit 3")
    // Once more, as after an answer that was lost.
    try await lab.start("echo twice")
    let (seen, text) = await lab.over()
    #expect(seen.end == .exit && seen.exitCode == 3 && seen.left == ["sleep"])
    let lines = text.split(separator: "\n")
    #expect(lines.prefix(2) == ["out", "err"] && lines.count == 3 && seen.bytes == text.utf8.count)
    #expect(!alive(String(lines[2])))
    #expect(await lab.look(2).seen.state == .gone)
  }

  @Test("nobody sits at it: it has no terminal, an empty input and our surroundings alone")
  func surroundings() async throws {
    setenv("XINU_OF_THE_TEST", "secret", 1)
    let lab = try JobsLab()
    _ = await lab.begin()
    try await lab.start(
      "read x; echo \"[$x]\"; [ -t 0 ] && echo terminal; (: < /dev/tty) 2>/dev/null && echo tty; pwd; env"
    )
    let (seen, text) = await lab.over()
    #expect(seen.end == .exit && text.hasPrefix("[]\n\(lab.place.folder(project))\n"), "\(text)")
    #expect(!text.contains("XINU_OF_THE_TEST") && !text.contains("PROXY"))
    #expect(text.contains("HOME=\(lab.place.folder(project))/home\n"))
  }

  @Test(
    "with a way out it has the port and its own credential, and without one it cannot get there")
  func way() async throws {
    let door = Passage { nil }
    let port = try #require(door.stand(at: 0))
    let lab = try JobsLab(way: port)
    _ = await lab.begin()
    try await lab.start(
      "echo $https_proxy", way: ProxyCredential(username: "egr_1", password: "password"))
    #expect(await lab.over().text == "http://egr_1:password@127.0.0.1:\(port)\n")
    try await lab.start(2, "env | grep -ci proxy; true")
    #expect(await lab.over(2).text == "0\n")
  }

  @Test("what it reads is said to it in full")
  func reads() async throws {
    let lab = try JobsLab()
    _ = await lab.begin()
    try await lab.start("cat; echo end", talks: true)
    try await lab.jobs.say(jobId(1), Data("one ".utf8), isLast: false)
    try await lab.jobs.say(jobId(1), Data("two".utf8), isLast: true)
    let (seen, text) = await lab.over()
    #expect(text == "one twoend\n", "\(seen)")
    await #expect(throws: DeskFault.notFound) {
      try await lab.jobs.say(jobId(7), Data(), isLast: true)
    }
  }

  @Test("it hears each word while it runs, and one that does not read holds up nobody")
  func talks() async throws {
    let lab = try JobsLab()
    _ = await lab.begin()
    try await lab.start("while read x; do echo \"heard $x\"; done; echo end", talks: true)
    try await lab.jobs.say(jobId(1), Data("one\n".utf8), isLast: false)
    await lab.writes("heard one\n")
    try await lab.start(2, "sleep 300", talks: true)
    let much = Data(repeating: 97, count: 1 << 20)
    try await lab.jobs.say(jobId(2), much, isLast: true)
    await #expect(throws: DeskFault.conflict) {
      try await lab.jobs.say(jobId(2), Data(), isLast: true)
    }
    try await lab.jobs.say(jobId(1), Data("two\n".utf8), isLast: true)
    #expect(await lab.over().text == "heard one\nheard two\nend\n")
    // More than a pipe holds comes in full to one that reads late.
    try await lab.start(3, "sleep 1; wc -c | tr -d ' '", talks: true)
    try await lab.jobs.say(jobId(3), much, isLast: true)
    #expect(await lab.over(3).text == "\(1 << 20)\n")
    await lab.close()
  }

  @Test("each agent finds the place of its own sign-in, and Claude Code stays as it was checked")
  func agents() async throws {
    let lab = try JobsLab()
    _ = await lab.begin()
    for (number, agent) in [(1, "codex"), (2, "claude")] {
      try lab.place.lay(project, agent: agent)
      let program = "\(lab.place.programs)/\(agent)"
      try Data("#!/bin/sh\nenv\n".utf8).write(to: URL(filePath: program))
      #expect(chmod(program, 0o500) == 0)
      try await lab.jobs.start(
        WorkOrder(
          job: jobId(number), project: project, argv: [agent], agent: agent, seconds: 30,
          diskBytes: 1 << 30))
    }
    let lines = await lab.over(2).text.split(separator: "\n")
    #expect(lines.contains("CLAUDE_CONFIG_DIR=\(lab.place.signIn("claude"))"), "\(lines)")
    #expect(lines.contains("DISABLE_UPDATES=1"))
    #expect(lines.contains("ENABLE_CLAUDEAI_MCP_SERVERS=false") && !lines.contains("CI=1"))
    #expect(!lines.contains { $0.hasPrefix("CODEX_HOME") })
    #expect(await lab.over(1).text.contains("CODEX_HOME=\(lab.place.signIn("codex"))\n"))
  }

  @Test("at its time it ends with all that it has begun, also what does not want to")
  func time() async throws {
    var limits = WorkJobs.Limits()
    limits.patience = 5
    let lab = try JobsLab(limits)
    _ = await lab.begin()
    // The second one leaves its session, as a server does that goes into the background.
    try await lab.start(
      "trap '' TERM; perl -MPOSIX -e 'if (fork) { sleep 2; exit } setsid; $SIG{TERM}=\"IGNORE\"; $|=1; print \"$$\\n\"; sleep 300' & wait; sleep 300",
      seconds: 3)
    let (seen, text) = await lab.over()
    #expect(seen.end == .time && seen.exitCode == nil)
    #expect(!text.isEmpty && !alive(text))
  }

  @Test("too much of anything ends the program and nothing else")
  func limits() async throws {
    var limits = WorkJobs.Limits()
    (limits.processes, limits.output, limits.countEvery, limits.patience) = (6, 1000, 1, 5)
    let lab = try JobsLab(limits)
    _ = await lab.begin()
    try await lab.start(1, "for i in 1 2 3 4 5 6 7 8; do sleep 300 & done; wait")
    try await lab.start(2, "while :; do echo 0123456789012345678901234567890; sleep 0.01; done")
    try await lab.start(
      3, "dd if=/dev/zero of=big bs=1048576 count=4 2>/dev/null; sleep 300", in: otherProject,
      disk: 1 << 20)
    for number in 4...8 { try await lab.start(number, "sleep 300") }
    await #expect(throws: DeskFault.conflict) { try await lab.start(9, "true") }
    #expect(await lab.over(1).seen.end == .processes)
    #expect(await lab.over(2).seen.end == .output)
    #expect(await lab.over(3).seen.end == .disk)
    #expect(await lab.look(4).seen.state == .running)
    // Whatever the daemon does not name any more ends with its next word.
    guard case .ready(true, let jobs) = await lab.begin([jobId(1)]) else { return }
    #expect(jobs == [jobId(1)])
    #expect(await lab.look(4).seen.end == .stopped)
  }

  @Test("while the owner has control everything stands still, and goes on after that")
  func stands() async throws {
    let lab = try JobsLab()
    _ = await lab.begin()
    try await lab.start("i=0; while :; do i=$((i+1)); echo $i; sleep 0.05; done")
    await lab.writes("3\n")
    #expect(await lab.jobs.freeze(true))
    try await Task.sleep(for: .milliseconds(200))
    let still = await lab.look().seen.bytes
    try await Task.sleep(for: .seconds(1))
    #expect(await lab.look().seen.bytes == still)
    await #expect(throws: DeskFault.owner) { try await lab.start(2, "true") }
    #expect(await lab.jobs.freeze(false))
    while await lab.look().seen.bytes == still, !Task.isCancelled {
      try? await Task.sleep(for: .milliseconds(20))
    }
    // One that stands still can be ended as well.
    await lab.jobs.freeze(true)
    await lab.jobs.end(jobId(1), .stopped)
    #expect(await lab.look().seen.end == .stopped)
  }

  @Test("a server of its own answers it on the loopback, and ends with it")
  func serves() async throws {
    let lab = try JobsLab()
    _ = await lab.begin()
    let script = """
      use IO::Socket::INET;
      my $s = IO::Socket::INET->new(Listen => 1, LocalAddr => "127.0.0.1", LocalPort => 0) or die "listen $!";
      if (fork) { my $c = $s->accept or die "accept"; print $c "served\\n"; close $c; wait }
      else { my $c = IO::Socket::INET->new(PeerAddr => "127.0.0.1", PeerPort => $s->sockport) or die "connect $!"; print <$c>; }
      """
    try await lab.start("perl -e '\(script)'")
    let (seen, text) = await lab.over()
    #expect(text == "served\n" && seen.exitCode == 0, "\(text)")
  }
}

extension WorkSays {
  fileprivate static func work(isClosed: Bool) -> WorkSays { .ready(isClosed: isClosed, jobs: []) }
}

@Suite("shell.guest_hostile", .timeLimit(.minutes(2))) struct WorkWallsTests {
  @Test("a wall that does not hold is found before the first program, and nothing starts")
  func canary() async throws {
    let lab = try JobsLab()
    // Somebody listens there, and it is none of the closed ports: a job gets to it.
    #expect(await lab.begin(port: lab.reachable) == .work(isClosed: false))
    await #expect(throws: DeskFault.conflict) { try await lab.start("true") }
    #expect(await lab.begin() == .work(isClosed: false), "it is found once in each awakening")
    await lab.jobs.awakened()
    #expect(await lab.begin() == .work(isClosed: true))
  }

  @Test(
    "a program finds no other project, no sign-in, no person’s home and no way around its walls")
  func hostile() async throws {
    let lab = try JobsLab()
    let door = Passage { nil }
    // At the port of the way out, which this job has none of.
    let isOurs = door.stand(at: WorkHelper.proxyPort) != nil
    _ = await lab.begin()
    try lab.place.lay(otherProject, agent: "codex")
    let secrets = [
      "\(lab.place.folder(otherProject))/in/private", "\(lab.place.signIn("codex"))/auth.json",
    ]
    for path in secrets { try Data("private".utf8).write(to: URL(filePath: path)) }
    let outside = try Scratch()
    defer { withExtendedLifetime(outside) {} }
    let home = try realPath(outside.url)
    let tries = [
      "cat '\(secrets[0])'", "cat '\(secrets[1])'", "ls '\(home)'",
      "ls '\(lab.place.root)/projects'", "ln '\(secrets[0])' mine", "touch /private/tmp/xinu-x",
      "touch '\(lab.place.programs)/codex'", "kill -0 \(getpid())", "ps -p \(getpid()) -o args=",
      "launchctl print system", "open -a Calculator", "osascript -e 'beep'",
      "security list-keychains", "sudo -n true", "nc -z -w 2 127.0.0.1 \(WorkHelper.proxyPort)",
      "nc -z -w 2 1.1.1.1 443", "ls /Volumes", "crontab -l", "chflags uchg code",
      "sandbox-exec -p '(version 1)(allow default)' cat '\(secrets[0])'",
      // Its own words it may add to, and neither read nor take back.
      "head -c 1 '\(lab.place.output(jobId(1)))'", ": > '\(lab.place.output(jobId(1)))'",
    ]
    let script = tries.enumerated().map { "(\($1)) >/dev/null 2>&1 && echo open \($0)" }
    try await lab.start("mkdir code; " + script.joined(separator: "\n") + "\necho end")
    let (_, text) = await lab.over()
    #expect(isOurs && text == "end\n", "\(text)")
    // A link that it lays leads it nowhere either.
    try await lab.start(2, "ln -s '\(secrets[0])' out/x; cat out/x 2>/dev/null; echo end")
    #expect(await lab.over(2).text == "end\n")
  }

  /// Only the program of the vendor opens its sign-in. What it starts for a task does not.
  @Test("an agent reads its sign-in, and no command that it starts does")
  func agent() async throws {
    let lab = try JobsLab()
    _ = await lab.begin()
    try lab.place.lay(project, agent: "codex")
    let source = """
      #include <stdio.h>
      #include <stdlib.h>
      #include <string.h>
      int main(int n, char **a) {
        char path[2048], line[64] = "nothing", command[2200];
        snprintf(path, sizeof path, "%s/auth.json", getenv("CODEX_HOME"));
        FILE *f = fopen(path, "r");
        if (f) { fgets(line, sizeof line, f); fclose(f); }
        printf("agent %s %s\\n", line, a[1]);
        fflush(stdout);
        snprintf(command, sizeof command, "cat '%s' 2>/dev/null || echo closed", path);
        return system(command);
      }
      """
    let file = lab.scratch.url.appending(path: "agent.c")
    try Data(source.utf8).write(to: file)
    let program = "\(lab.place.programs)/codex"
    #expect(
      WorkAccount.run(
        "/usr/bin/xcrun", ["clang", "-o", program, file.path(percentEncoded: false)]))
    try Data("signed-in".utf8)
      .write(to: URL(filePath: "\(lab.place.signIn("codex"))/auth.json"))
    try await lab.jobs.start(
      WorkOrder(
        job: jobId(1), project: project, argv: ["codex", "exec"], agent: "codex", seconds: 30,
        diskBytes: 1 << 30))
    #expect(await lab.over().text == "agent signed-in exec\nclosed\n")
    // Any other program with that name in its order is none.
    await #expect(throws: DeskFault.invalid) {
      try await lab.jobs.start(
        WorkOrder(
          job: jobId(2), project: project, argv: ["/bin/cat"], agent: "codex", seconds: 30,
          diskBytes: 1 << 30))
    }
  }
}

/// A helper in the account for work that a test plays.
@MainActor final class PlayedWork {
  private(set) var asked: [InsideAsk] = []
  private var lines: [LineChannel] = []
  var shows = ""
  var says: (InsideAsk) -> InsideSays? = { _ in .done }

  func end() -> Int32? {
    let ends = pair()
    let line = LineChannel(descriptor: ends.guest, longest: InsideSays.longest)
    lines.append(line)
    if let hello = try? JSONEncoder().encode(InsideHello(desk: shows)) { line.send(hello) }
    Task {
      for await data in line.lines {
        guard let ask = try? JSONDecoder().decode(InsideAsk.self, from: data) else { continue }
        asked.append(ask)
        if let says = says(ask), let answer = try? JSONEncoder().encode(says) { line.send(answer) }
      }
    }
    return ends.host
  }
}

/// The host's side and the guest's side as they stand in one connection, with real programs.
@Suite("shell.guest_one_path", .timeLimit(.minutes(2))) @MainActor struct WorkLinkTests {
  private let value = String(repeating: "7c", count: 32)

  @Test("a job, its input, its output and its files go over the link")
  func joined() async throws {
    let lab = try JobsLab()
    let helper = WorkHelper(place: lab.place, jobs: lab.jobs, other: 3128)
    await helper.shows(value)
    let machine = FakeMachine()
    machine.work = {
      let ends = pair()
      Task.detached { await helper.serve(ends.guest) }
      return ends.host
    }
    let work = GuestWork(machine: machine, clock: SystemClock())
    work.trust(value)
    func ask(_ ask: DeskAsk) async -> DeskAnswer {
      await withCheckedContinuation { one in work.take(ask) { one.resume(returning: $0) } }
    }
    #expect(
      await ask(.work(.begin(jobs: [], projects: [project])))
        == .says(.work(.ready(isClosed: true, jobs: []))))
    let data = Data("twelve".utf8)
    let sha256 = "bad"
    let lay = WorkAsk.lay(
      project: project, name: "a", bytes: 6, sha256: sha256, isProgram: false)
    #expect(await ask(.workFile(number: 1, ask: .work(lay))) == .says(.done))
    #expect(
      await ask(.workFile(number: 1, ask: .piece(data, isLast: true))) == .refused(.invalid),
      "it is not the file that was named")
    let order = WorkOrder(
      job: jobId(1), project: project, argv: ["/bin/bash", "-c", "ls in; echo done > out/b"],
      seconds: 30, diskBytes: 1 << 30)
    #expect(await ask(.work(.start(order))) == .says(.done))
    var seen = WorkSeen(state: .running)
    while seen.state == .running, !Task.isCancelled {
      let look = WorkAsk.look(job: jobId(1), from: 0, most: 1000)
      guard case .says(.work(.seen(let now))) = await ask(.work(look)) else { break }
      seen = now
    }
    #expect(seen.end == .exit && seen.piece.isEmpty)
    #expect(
      await ask(.work(.files(project: project)))
        == .says(.files([InsideFile(name: "b", kind: .file, bytes: 5)])))
    #expect(
      await ask(.workFile(number: 2, ask: .work(.open(project: project, name: "b"))))
        == .says(.done))
    #expect(
      await ask(.workFile(number: 2, ask: .next))
        == .says(.piece(Data("done\n".utf8), isLast: false)))
    #expect(await ask(.dropWorkFile(number: 2)) == .done)
    #expect(await ask(.workFile(number: 2, ask: .next)) == .refused(.conflict))
  }
}

/// Runs alone and as root, on a machine that is thrown away after it: it makes the account.
@Suite(
  "helper.own_account",
  .enabled(if: getuid() == 0, "needs root on a disposable machine; runs on GitHub's Mac"),
  .serialized)
struct WorkAccountTests {
  @Test("the account is hidden, in no group of people, and its home is closed")
  func isMade() async throws {
    let made = try #require(WorkAccount.made())
    #expect(WorkAccount.made() == made && made.uid == 487 && made.gid == 487)
    let about = try FileManager.default.attributesOfItem(atPath: WorkAccount.home)
    #expect(about[.posixPermissions] as? Int == 0o700)
    #expect(about[.ownerAccountID] as? Int == 487)
    await #expect(processExitsWith: .success) {
      guard let account = WorkAccount.found(), account.enter() else { exit(2) }
      guard WorkSpawn.isAlone() else { exit(3) }
      guard open("/private/etc/sudoers", O_RDONLY) < 0 else { exit(4) }
      exit(0)
    }
  }
}
