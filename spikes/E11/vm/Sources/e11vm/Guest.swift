import AppKit
import Virtualization

@MainActor final class Guest: NSObject, VZVirtualMachineDelegate {
  let parts: Parts
  let card: Card?
  var machine: VZVirtualMachine!
  var screen: Screen!
  var server: Control!
  var relay: Relay?
  var sharing: Door?
  let began = Date()

  init(folder: URL) {
    parts = Parts(folder: folder)
    card = option("--card") == "dead" ? Card() : nil
  }

  func begin() {
    do {
      let c = try parts.configuration(
        memoryMb: UInt64(option("--memory") ?? "4096")!, cpus: Int(option("--cpus") ?? "2")!,
        seed: option("--seed").map { URL(filePath: $0) }, card: card)
      do { try c.validateSaveRestoreSupport(); say("saving is supported by this configuration") } catch {
        say("saving is not supported: \(error as NSError)")
      }
      machine = VZVirtualMachine(configuration: c)
      machine.delegate = self
      screen = Screen(machine)
      server = Control(path: parts.control.path, guest: self)
      sharing = Door(path: parts.sharing.path) { client in
        self.socket.connect(toPort: 5900) { result in
          guard case .success(let link) = result else { close(client); return }
          let guest = dup(link.fileDescriptor)
          link.close()
          let both = DispatchGroup()
          pump(client, guest, both)
          pump(guest, client, both)
          both.notify(queue: .global()) { close(client); close(guest) }
        }
      }
      if let port = option("--proxy").flatMap(UInt16.init) {
        relay = Relay(port: port)
        socket.setSocketListener(relay!.listener, forPort: 3128)
      }
      if arguments.contains("--restore") {
        machine.restoreMachineStateFrom(url: parts.state) { error in
          if let error { fail("restore: \(error as NSError)") }
          self.took("restored")
          self.machine.resume { r in self.took("resumed \(r)") }
        }
        return
      }
      let options = VZMacOSVirtualMachineStartOptions()
      if arguments.contains("--provision") {
        let first = VZMacGuestProvisioningOptions()
        first.fullName = "Xinu"
        first.username = "xinu"
        guard let password = ProcessInfo.processInfo.environment["E11_GUEST_PASSWORD"], !password.isEmpty else {
          fail("no E11_GUEST_PASSWORD")
        }
        first.password = password
        first.logsInAutomatically = true
        first.enablesRemoteLogin = false
        try options.setGuestProvisioning(first)
      }
      machine.start(options: options) { error in
        if let error { fail("start: \(error as NSError)") }
        self.took("started")
      }
    } catch { fail("\(error as NSError)") }
  }

  var socket: VZVirtioSocketDevice { machine.socketDevices[0] as! VZVirtioSocketDevice }
  func took(_ what: String) { say(String(format: "%@ after %.2f s", what, Date().timeIntervalSince(began))) }
  nonisolated func guestDidStop(_ vm: VZVirtualMachine) {
    DispatchQueue.main.async { self.took("guest stopped by itself"); self.leave() }
  }
  nonisolated func virtualMachine(_ vm: VZVirtualMachine, didStopWithError error: Error) { fail("stopped: \(error as NSError)") }
  func leave() -> Never { unlink(parts.control.path); unlink(parts.sharing.path); exit(0) }

  /// One command, one answer. `done` may be called later.
  func command(_ words: [String], rest: String, done: @escaping (String) -> Void) {
    let from = Date()
    func timed(_ what: String) -> String { String(format: "%@ in %.2f s", what, Date().timeIntervalSince(from)) }
    switch words.first {
    case "status": done("state \(machine.state.rawValue) frames \(card?.seen.description ?? "no card") relayed \(relay?.count ?? 0)")
    case "pause": machine.pause { r in done(timed("pause \(r)")) }
    case "resume": machine.resume { r in done(timed("resume \(r)")) }
    case "save":
      machine.pause { r in
        guard case .success = r else { return done("pause \(r)") }
        self.machine.saveMachineStateTo(url: self.parts.state) { error in
          done(error.map { "save failed: \($0 as NSError)" } ?? timed("saved"))
          if error == nil { self.machine.stop { _ in self.leave() } }
        }
      }
    case "balloon":
      let device = machine.memoryBalloonDevices[0] as! VZVirtioTraditionalMemoryBalloonDevice
      device.targetVirtualMachineMemorySize = UInt64(words[1])! << 20
      done("asked")
    case "stop": do { try machine.requestStop(); done("asked") } catch { done("\(error as NSError)") }
    case "kill": machine.stop { error in done(timed("killed \(String(describing: error))")); self.leave() }
    case "shot": screen.shot(URL(filePath: words[1]), done)
    case "layers": done(screen.layers(URL(filePath: words[1])))
    case "own": screen.own(seconds: Double(words[1])!, edge: words.count > 2 ? Int(words[2])! : 1280, direct: words.last == "direct", done)
    case "owndelay": screen.ownDelay(done)
    case "stream": screen.stream(seconds: Double(words[1])!, done)
    case "type": screen.enter(rest); done("typed")
    case "key": screen.key(words[1], words.dropFirst(2)); done("pressed")
    case "click": screen.click(Double(words[1])!, Double(words[2])!); done("clicked")
    case "delay": screen.delay(done)
    case "sh":
      socket.connect(toPort: 5000) { result in
        guard case .success(let link) = result else { return done("no helper: \(result)") }
        let fd = dup(link.fileDescriptor)
        link.close()
        DispatchQueue.global().async {
          let line = rest + "\n"
          _ = line.withCString { write(fd, $0, strlen($0)) }
          shutdown(fd, SHUT_WR)
          let answer = FileHandle(fileDescriptor: fd, closeOnDealloc: true).readDataToEndOfFile()
          DispatchQueue.main.async { done(String(decoding: answer, as: UTF8.self)) }
        }
      }
    default: done("unknown")
    }
  }
}

/// Hands each connection of the guest to one port of the host, the proxy, and to nothing else.
final class Relay: NSObject, VZVirtioSocketListenerDelegate {
  let port: UInt16
  let listener = VZVirtioSocketListener()
  private(set) var count = 0
  init(port: UInt16) { self.port = port; super.init(); listener.delegate = self }

  func listener(_ l: VZVirtioSocketListener, shouldAcceptNewConnection c: VZVirtioSocketConnection, from d: VZVirtioSocketDevice) -> Bool {
    count += 1
    let guest = dup(c.fileDescriptor)
    let port = self.port
    DispatchQueue.global().async {
      let out = socket(AF_INET, SOCK_STREAM, 0)
      var to = sockaddr_in()
      to.sin_family = sa_family_t(AF_INET)
      to.sin_port = port.bigEndian
      to.sin_addr.s_addr = inet_addr("127.0.0.1")
      let ok = withUnsafePointer(to: &to) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(out, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
      }
      guard ok == 0 else { close(out); close(guest); return }
      // The credential of this start is added here, on the host: the guest never holds it.
      var head: [UInt8] = []
      var byte: UInt8 = 0
      while head.count < 16384, !head.suffix(2).elementsEqual([13, 10]) {
        guard read(guest, &byte, 1) == 1 else { close(out); close(guest); return }
        head.append(byte)
      }
      head += Array("Proxy-Authorization: \(ProcessInfo.processInfo.environment["E11_PROXY"] ?? "none")\r\n".utf8)
      _ = write(out, head, head.count)
      let both = DispatchGroup()
      pump(guest, out, both)
      pump(out, guest, both)
      both.notify(queue: .global()) { close(out); close(guest) }
    }
    return true
  }
}

func pump(_ from: Int32, _ to: Int32, _ group: DispatchGroup) {
  group.enter()
  Thread.detachNewThread {
    var buffer = [UInt8](repeating: 0, count: 65536)
    loop: while true {
      let n = read(from, &buffer, buffer.count)
      if n <= 0 { break }
      var sent = 0
      while sent < n {
        let w = buffer.withUnsafeBytes { write(to, $0.baseAddress! + sent, n - sent) }
        if w <= 0 { break loop }
        sent += w
      }
    }
    shutdown(to, SHUT_WR)
    group.leave()
  }
}

/// A socket file in the guest's folder (mode 0700). Every connection is handed on, on the main queue.
final class Door {
  private let source: DispatchSourceRead
  init(path: String, take: @escaping @MainActor (Int32) -> Void) {
    unlink(path)
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    var at = sockaddr_un()
    at.sun_family = sa_family_t(AF_UNIX)
    guard path.utf8.count < 104 else { fail("the folder's path is too long") }
    withUnsafeMutableBytes(of: &at.sun_path) { $0.copyBytes(from: path.utf8) }
    let bound = withUnsafePointer(to: &at) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    guard bound == 0, listen(fd, 4) == 0 else { fail("door \(errno)") }
    signal(SIGPIPE, SIG_IGN)
    source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
    source.setEventHandler {
      let client = accept(fd, nil, nil)
      if client >= 0 { MainActor.assumeIsolated { take(client) } }
    }
    source.resume()
  }
}

/// One line in, the answer out.
final class Control {
  private let door: Door
  init(path: String, guest: Guest) {
    door = Door(path: path) { client in
      DispatchQueue.global().async {
        let line = String(decoding: FileHandle(fileDescriptor: client, closeOnDealloc: false).readDataToEndOfFile(), as: UTF8.self)
          .trimmingCharacters(in: .newlines)
        let words = line.split(separator: " ").map(String.init)
        let rest = line.split(separator: " ", maxSplits: 1).dropFirst().first.map(String.init) ?? ""
        DispatchQueue.main.async {
          guest.command(words, rest: rest) { answer in
            let text = answer + "\n"
            _ = text.withCString { write(client, $0, strlen($0)) }
            close(client)
          }
        }
      }
    }
  }
}
