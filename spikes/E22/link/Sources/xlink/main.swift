import Foundation
import IrohLib
import XinuLink

setvbuf(stdout, nil, _IOLBF, 0)
var a: [String: String] = [:]
let args = Array(CommandLine.arguments.dropFirst())
let mode = args.first ?? ""
var i = 1
while i + 1 < args.count { a[String(args[i].dropFirst(2))] = args[i + 1]; i += 2 }
func out(_ d: [String: Any]) { print(String(decoding: try! JSONSerialization.data(withJSONObject: d, options: [.sortedKeys]), as: UTF8.self)) }
func ms(_ from: Date, _ to: Date = Date()) -> Double { (to.timeIntervalSince(from) * 10000).rounded() / 10 }
func relays() -> Relays {
  switch a["relay"] ?? "none" {
  case "none": .none
  case "public": .publicOnes
  default: .own(a["relay"]!.split(separator: ",").map(String.init), token: a["token"])
  }
}
func key() throws -> Data? {
  guard let f = a["key"] else { return nil }
  if let d = FileManager.default.contents(atPath: f) { return d }
  let d = SecretKey.generate().toBytes()
  FileManager.default.createFile(atPath: f, contents: d, attributes: [.posixPermissions: 0o600])
  return d
}
func paths(_ c: Connection?) -> [[String: Any]] {
  (c?.paths() ?? []).map { ["kind": $0.isRelay ? "relay" : "direct", "used": $0.isSelected, "rtt": $0.rttMs, "tx": $0.stats.udpTxBytes, "rx": $0.stats.udpRxBytes, "lost": $0.stats.lostPackets, "to": $0.remoteAddr] }
}
func chosen(_ c: Connection?) -> String { c?.paths().first { $0.isSelected }.map { $0.isRelay ? "relay" : "direct" } ?? "-" }
func median(_ x: [Double]) -> Double { x.isEmpty ? -1 : x.sorted()[x.count / 2] }

if mode == "id" { print(try SecretKey.fromBytes(bytes: key()!).public().description); exit(0) }
if mode == "host" {
  let ep = try await bindEndpoint(key: key(), relays: relays(), lookUp: a["lookup"] == "on", serve: true)
  let t = Date()
  if a["relay"] ?? "none" != "none" {
    Task { await ep.online(); out(["online": ms(t), "relay": ep.addr().relayUrl() ?? "-"]) }
  }
  out(["id": ep.id().description, "direct": ep.boundSockets(), "addr": ep.addr().directAddresses()])
  let f = Forwarder(endpoint: ep, daemon: SocketWay(local: a["to"]!), list: a["allow"]!)
  Task { while true { try? await Task.sleep(for: .seconds(60)); let u = usage(); out(["cpuMs": u.cpuMs, "mb": u.footprintMB]) } }
  await f.run()
  exit(0)
}

if mode == "duo" { try await runDuo(a, key: key()!); exit(0) }
if mode == "flood" { try await runFlood(a); exit(0) }
if mode == "soak" { try await runSoak(a, key: key()!); exit(0) }
/// What a probe talks through.
func way() async throws -> (any Way, IrohWay?, String, bindMs: Double) {
  let t = Date()
  if let u = a["url"] { return (SocketWay(host: u, port: UInt16(a["port"] ?? "443")!, tls: a["port"] == nil), nil, u, 0) }
  let ep = try await bindEndpoint(key: key(), relays: relays(), lookUp: a["lookup"] == "on", serve: false)
  let w = try IrohWay(
    endpoint: ep, host: a["host"]!, relay: a["dial"],
    direct: (a["direct"] ?? "").split(separator: ",").map(String.init))
  return (w, w, "localhost", ms(t))
}

let start = Date()
let (w, iroh, name, bindMs) = try await way()
if mode == "pipe" {
  // For a client that knows nothing of iroh: each connection to this port is one stream to the host.
  let port = try await listenLocally { caller in
    Task {
      do {
        let stream = try await w.open()
        await joinStreams(caller, stream)
      } catch { out(["failed": String("\(error)".prefix(200))]) }
      caller.abort()
    }
  }
  out(["port": Int(port)])
  while true { try await Task.sleep(for: .seconds(3600)) }
}
let http = Http(w, host: name)
switch mode {
case "once":
  let c = Date()
  _ = try await iroh?.connect()
  let connectMs = ms(c)
  let (s, _) = try await http.call("POST", "/v1/hello", Data("nonce".utf8))
  out(["bind": bindMs, "connect": connectMs, "first": ms(start), "status": s, "path": chosen(await iroh?.connection), "mb": usage().footprintMB])
case "bench":
  let (s, _) = try await http.call("POST", "/v1/hello", Data("nonce".utf8))
  var r: [String: Any] = ["first": ms(start), "status": s, "pathFirst": chosen(await iroh?.connection)]
  try await Task.sleep(for: .seconds(3))
  r["path"] = chosen(await iroh?.connection)
  var warm: [Double] = []
  for _ in 0..<40 { let t = Date(); _ = try await http.call("POST", "/v1/echo", Data(count: 300)); warm.append(ms(t)) }
  r["warm"] = median(warm); r["warmWorst"] = warm.max()
  let ws = try await http.socket("/v1/stream")
  var echo: [Double] = []
  for n in 0..<40 {
    let t = Date(); try await ws.send("m\(n)")
    while try await ws.receive() != "m\(n)" {}
    echo.append(ms(t))
  }
  ws.close(); r["ws"] = median(echo)
  if a["file"] != "no" {
    let u0 = usage()
    var t = Date(); let (_, f) = try await http.call("GET", "/v1/file?mb=" + (a["mb"] ?? "25")); let down = ms(t)
    t = Date(); let (us, _) = try await http.call("POST", "/v1/up", f); let up = ms(t)
    r["down"] = down; r["up"] = up; r["bytes"] = f.count; r["upStatus"] = us
    r["downMBs"] = Double(f.count) / 1000 / down; r["upMBs"] = Double(f.count) / 1000 / up; r["cpuFiles"] = usage().cpuMs - u0.cpuMs
  }
  r["mb"] = usage().footprintMB; r["paths"] = paths(await iroh?.connection); out(r)
case "idle":
  let ws = try await http.socket("/v1/stream")
  try await Task.sleep(for: .seconds(5))
  let u0 = usage(), s0 = await iroh?.connection?.stats(), t = Date()
  let secs = Double(a["for"] ?? "600")!
  let reader = Task { var n = 0; while (try? await ws.receive()) != nil { n += 1 }; return n }
  try await Task.sleep(for: .seconds(secs))
  let u1 = usage(), s1 = await iroh?.connection?.stats()
  out(["secs": ms(t) / 1000, "cpuMs": u1.cpuMs - u0.cpuMs, "mb": u1.footprintMB, "path": chosen(await iroh?.connection),
    "tx": (s1?.udpTxBytes ?? 0) - (s0?.udpTxBytes ?? 0), "rx": (s1?.udpRxBytes ?? 0) - (s0?.udpRxBytes ?? 0),
    "txN": (s1?.udpTxDatagrams ?? 0) - (s0?.udpTxDatagrams ?? 0), "rxN": (s1?.udpRxDatagrams ?? 0) - (s0?.udpRxDatagrams ?? 0), "paths": paths(await iroh?.connection)])
  ws.close(); _ = await reader.value
case "plant":
  // A known text in the address, the body and a WebSocket message, both ways, so a capture can be searched for it.
  let text = a["text"]!, body = Data(String(repeating: text + "\n", count: 200).utf8)
  let (s1, back) = try await http.call("POST", "/v1/echo", body)
  let (s2, _) = try await http.call("POST", "/v1/up?name=" + text, body)
  let ws = try await http.socket("/v1/stream")
  for _ in 0..<20 { try await ws.send(text); _ = try await ws.receive() }
  ws.close()
  out(["status": [s1, s2], "echoed": back == body, "path": chosen(await iroh?.connection)])
case "watch":
  // Events every 100 ms. Prints each silence, each change of path and each new stream.
  let until = Date().addingTimeInterval(Double(a["for"] ?? "60")!)
  var last = Date(), was = ""
  Task { while true { try? await Task.sleep(for: .milliseconds(50)); let p = chosen(await iroh?.connection); if p != was { was = p; out(["at": ms(start), "path": p]) } } }
  while Date() < until {
    do {
      let ws = try await http.socket("/v1/stream?every=100")
      out(["at": ms(start), "stream": "open", "gap": ms(last)])
      last = Date()
      while Date() < until { _ = try await ws.receive(); let g = ms(last); last = Date(); if g > 400 { out(["at": ms(start), "silence": g]) } }
      ws.close()
    } catch { out(["at": ms(start), "stream": "lost", "why": String("\(error)".prefix(120))]); try? await Task.sleep(for: .milliseconds(200)) }
  }
default: print("host | id | pipe | once | bench | idle | watch"); exit(2)
}
if let iroh { try? await iroh.endpoint.close() }
exit(0)
