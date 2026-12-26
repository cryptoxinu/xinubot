import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit
import VideoToolbox

// The guest's end of the link, for the spike only: port 5000 runs one line in a shell and answers its output, and
// 127.0.0.1:3128 passes every connection to port 3128 of the host. Its owner is the guest's root; the guest holds nothing.

signal(SIGPIPE, SIG_IGN)

func vsock(_ cid: UInt32, _ port: UInt32) -> sockaddr_vm {
  var a = sockaddr_vm()
  a.svm_len = UInt8(MemoryLayout<sockaddr_vm>.size)
  a.svm_family = sa_family_t(AF_VSOCK)
  a.svm_port = port
  a.svm_cid = cid
  return a
}
func with<T, R>(_ value: inout T, _ body: (UnsafePointer<sockaddr>, socklen_t) -> R) -> R {
  withUnsafePointer(to: &value) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { body($0, socklen_t(MemoryLayout<T>.size)) }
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

// `scan` tries every port of the host and of the hypervisor over the link and names those that answer. A port that says
// nothing within a second counts as silent; 512 are asked at a time.
if CommandLine.arguments.dropFirst().first == "scan" {
  var limit = rlimit(rlim_cur: 2048, rlim_max: 2048)
  setrlimit(RLIMIT_NOFILE, &limit)
  for cid in [UInt32(VMADDR_CID_HOST), UInt32(VMADDR_CID_HYPERVISOR), UInt32(VMADDR_CID_RESERVED)] {
    var open: [UInt32] = [], silent = 0, reasons: [Int32: Int] = [:]
    for first in stride(from: UInt32(1), through: 65535, by: 512) {
      var asked: [(UInt32, pollfd)] = []
      for port in first...min(first + 511, 65535) {
        let s = socket(AF_VSOCK, SOCK_STREAM, 0)
        guard s >= 0 else { reasons[errno, default: 0] += 1; continue }
        _ = fcntl(s, F_SETFL, O_NONBLOCK)
        var to = vsock(cid, port)
        if with(&to, { connect(s, $0, $1) }) == 0 { open.append(port); close(s); continue }
        if errno == EINPROGRESS { asked.append((port, pollfd(fd: s, events: Int16(POLLOUT), revents: 0))) } else {
          reasons[errno, default: 0] += 1
          close(s)
        }
      }
      let until = Date().addingTimeInterval(1)
      while !asked.isEmpty, Date() < until {
        var fds = asked.map { $0.1 }
        poll(&fds, nfds_t(fds.count), 50)
        var left: [(UInt32, pollfd)] = []
        for (i, one) in asked.enumerated() {
          if fds[i].revents == 0 { left.append(one); continue }
          var error: Int32 = 0
          var size = socklen_t(4)
          getsockopt(one.1.fd, SOL_SOCKET, SO_ERROR, &error, &size)
          if error == 0 { open.append(one.0) } else { reasons[error, default: 0] += 1 }
          close(one.1.fd)
        }
        asked = left
      }
      silent += asked.count
      for one in asked { close(one.1.fd) }
    }
    print("cid \(cid): open \(open), silent \(silent), refused by errno \(reasons)")
  }
  exit(0)
}

// `encoder` asks for a hardware H.264 encoder and encodes two seconds of pictures with whichever there is.
if CommandLine.arguments.dropFirst().first == "encoder" {
  for hardware in [true, false] {
    var session: VTCompressionSession?
    let want = [kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: hardware] as CFDictionary
    let made = VTCompressionSessionCreate(
      allocator: nil, width: 1280, height: 800, codecType: kCMVideoCodecType_H264, encoderSpecification: want,
      imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &session)
    guard made == noErr, let session else { print("hardware required \(hardware): refused \(made)"); continue }
    VTSessionSetProperty(session, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
    var pixels: CVPixelBuffer?
    CVPixelBufferCreate(nil, 1280, 800, kCVPixelFormatType_32BGRA, nil, &pixels)
    let from = Date()
    nonisolated(unsafe) var bytes = 0
    for i in 0..<60 {
      CVPixelBufferLockBaseAddress(pixels!, [])
      memset(CVPixelBufferGetBaseAddress(pixels!)!, Int32(i * 4), CVPixelBufferGetDataSize(pixels!) / 2)
      CVPixelBufferUnlockBaseAddress(pixels!, [])
      VTCompressionSessionEncodeFrame(
        session, imageBuffer: pixels!, presentationTimeStamp: CMTime(value: CMTimeValue(i), timescale: 30), duration: .invalid,
        frameProperties: nil, infoFlagsOut: nil
      ) { _, _, sample in bytes += sample?.dataBuffer?.dataLength ?? 0 }
    }
    VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid)
    print("hardware required \(hardware): 60 pictures in \(Int(Date().timeIntervalSince(from) * 1000)) ms, \(bytes) bytes")
  }
  exit(0)
}

// `capture <seconds> [ask]`, as the signed-in user: whether this program may see the screen and send input, and how many
// pictures it gets. With `ask` the guest shows its question.
if CommandLine.arguments.dropFirst().first == "capture" {
  final class Count: NSObject, SCStreamOutput {
    nonisolated(unsafe) var whole = 0, idle = 0
    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
      if sample.imageBuffer == nil { idle += 1 } else { whole += 1 }
    }
  }
  let ask = CommandLine.arguments.last == "ask"
  print("may see \(CGPreflightScreenCaptureAccess()), may send input \(CGPreflightPostEventAccess())")
  if ask { print("asked: see \(CGRequestScreenCaptureAccess()), input \(CGRequestPostEventAccess())") }
  let seconds = Double(CommandLine.arguments.dropFirst(2).first ?? "3") ?? 3
  Task {
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
      guard let screen = content.displays.first else { print("no screen"); exit(1) }
      let s = SCStreamConfiguration()
      s.width = 1280
      s.height = 800
      s.minimumFrameInterval = CMTime(value: 1, timescale: 60)
      let count = Count()
      let stream = SCStream(filter: SCContentFilter(display: screen, excludingWindows: []), configuration: s, delegate: nil)
      try stream.addStreamOutput(count, type: .screen, sampleHandlerQueue: DispatchQueue(label: "frames"))
      try await stream.startCapture()
      try await Task.sleep(for: .seconds(seconds))
      try await stream.stopCapture()
      print("\(count.whole) pictures and \(count.idle) empty in \(seconds) s")
      exit(0)
    } catch { print("capture failed: \(error as NSError)"); exit(1) }
  }
  dispatchMain()
}

/// 127.0.0.1:5900 of the guest, its own Screen Sharing, for the host's end of the link.
Thread.detachNewThread {
  let door = socket(AF_VSOCK, SOCK_STREAM, 0)
  var at = vsock(UInt32.max, 5900)
  guard with(&at, { bind(door, $0, $1) }) == 0, listen(door, 8) == 0 else { print("sharing \(errno)"); return }
  while true {
    let client = accept(door, nil, nil)
    if client < 0 { continue }
    let local = socket(AF_INET, SOCK_STREAM, 0)
    var to = sockaddr_in()
    to.sin_family = sa_family_t(AF_INET)
    to.sin_port = UInt16(5900).bigEndian
    to.sin_addr.s_addr = inet_addr("127.0.0.1")
    guard with(&to, { connect(local, $0, $1) }) == 0 else { close(local); close(client); continue }
    let both = DispatchGroup()
    pump(client, local, both)
    pump(local, client, both)
    both.notify(queue: .global()) { close(client); close(local) }
  }
}

Thread.detachNewThread {
  let door = socket(AF_INET, SOCK_STREAM, 0)
  var yes: Int32 = 1
  setsockopt(door, SOL_SOCKET, SO_REUSEADDR, &yes, 4)
  var at = sockaddr_in()
  at.sin_family = sa_family_t(AF_INET)
  at.sin_port = UInt16(3128).bigEndian
  at.sin_addr.s_addr = inet_addr("127.0.0.1")
  guard with(&at, { bind(door, $0, $1) }) == 0, listen(door, 64) == 0 else { print("relay \(errno)"); return }
  while true {
    let client = accept(door, nil, nil)
    if client < 0 { continue }
    let host = socket(AF_VSOCK, SOCK_STREAM, 0)
    var to = vsock(UInt32(VMADDR_CID_HOST), 3128)
    guard with(&to, { connect(host, $0, $1) }) == 0 else { close(host); close(client); continue }
    let both = DispatchGroup()
    pump(client, host, both)
    pump(host, client, both)
    both.notify(queue: .global()) { close(client); close(host) }
  }
}

let door = socket(AF_VSOCK, SOCK_STREAM, 0)
var at = vsock(UInt32.max, 5000)
guard with(&at, { bind(door, $0, $1) }) == 0, listen(door, 8) == 0 else { print("link \(errno)"); exit(1) }
while true {
  let client = accept(door, nil, nil)
  if client < 0 { continue }
  Thread.detachNewThread {
    let line = String(decoding: FileHandle(fileDescriptor: client, closeOnDealloc: false).readDataToEndOfFile(), as: UTF8.self)
    let shell = Process()
    shell.executableURL = URL(filePath: "/bin/zsh")
    shell.arguments = ["-c", line]
    let output = FileHandle(fileDescriptor: client, closeOnDealloc: false)
    shell.standardOutput = output
    shell.standardError = output
    shell.standardInput = FileHandle.nullDevice
    do { try shell.run(); shell.waitUntilExit() } catch { output.write(Data("\(error)".utf8)) }
    close(client)
  }
}
