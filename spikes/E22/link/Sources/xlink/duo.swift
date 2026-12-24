import Foundation
import IrohLib
import XinuLink

/// A host that is on both relays all the time, with one key.
func runDuo(_ a: [String: String], key k: Data) async throws {
  let secret = try SecretKey.fromBytes(bytes: k), own = a["own"]!, list = a["allow"]!, t0 = Date()
  let e1 = try await bindEndpoint(key: k, relays: .own([own], token: nil), lookUp: false, serve: true)
  let e2 = try await bindEndpoint(key: k, relays: a["free"] == "public" ? .publicOnes : .own([a["free"]!], token: nil), lookUp: false, serve: true)
  Task {
    var was = false, sent = "", at = Date.distantPast
    while true {
      let up = e1.homeRelayStatus().first?.isConnected ?? false
      let now = (try? String(contentsOfFile: list, encoding: .utf8)) ?? ""
      if (up && !was) || now != sent || Date().timeIntervalSince(at) > 60 {
        let keys = now.split(separator: "\n").map(String.init)
        if await pushKeys(keys, relay: own, secret: secret) { out(["at": ms(t0), "keys": keys.count]); sent = now; at = Date() }
      }
      if up != was { out(["at": ms(t0), "own": up]); was = up }
      try? await Task.sleep(for: .milliseconds(500))
    }
  }
  Task { await e2.online(); out(["at": ms(t0), "free": e2.addr().relayUrl() ?? "-"]) }
  Task { while true { try? await Task.sleep(for: .seconds(60)); let u = usage(); out(["cpuMs": u.cpuMs, "mb": u.footprintMB]) } }
  let to = SocketWay(local: a["to"]!)
  async let one: Void = Forwarder(endpoint: e1, daemon: to, list: list).run()
  async let two: Void = Forwarder(endpoint: e2, daemon: to, list: list).run()
  _ = await (one, two)
}

final class Seen: @unchecked Sendable { var after = 0, events = 0, wrong = 0, worst = 0.0, last = Date(), done = false }

/// Messages with an operation id, kept until acknowledged; events by cursor. At the end both sides are compared.
func runSoak(_ a: [String: String], key: Data) async throws {
  let t0 = Date()
  let duo = DualWay(
    key: key, host: a["host"]!, relays: [.own: .init(url: a["own"]!), .free: .init(url: a["free"]!)],
    choice: Choice(rawValue: a["choice"] ?? "auto")!, retryOwn: Double(a["back"] ?? "30")!,
    direct: (a["direct"] ?? "").split(separator: ",").map(String.init),
    say: { out(["at": ms(t0), "say": $0]) }
  ) { w in
    let (s, _) = try await Http(w).call("POST", "/v1/hello", Data("nonce".utf8))
    guard s == 200 else { throw Failure("status \(s)") }
  }
  let http = Http(duo), secs = Double(a["for"] ?? "60")!, every = Int(a["every"] ?? "250")!, box = Seen()
  let watcher = Task { await duo.watch() }
  let reader = Task {
    while !box.done {
      do {
        let ws = try await http.socket("/v1/events?after=\(box.after)")
        while true {
          let m = try JSONSerialization.jsonObject(with: Data(try await ws.receive().utf8)) as! [String: Any]
          guard let seq = m["seq"] as? Int else { continue }
          if seq != box.after + 1 { box.wrong += 1 }
          box.after = seq; box.events += 1
          let g = ms(box.last); box.last = Date(); box.worst = max(box.worst, g)
          if g > Double(every) + 1500 { out(["at": ms(t0), "silence": g]) }
        }
      } catch { try? await Task.sleep(for: .milliseconds(300)) }
    }
  }
  for step in (a["flip"] ?? "").split(separator: ",") {  // "8:free,16:own": at these seconds
    let p = step.split(separator: ":")
    Task {
      try? await Task.sleep(for: .seconds(Double(p[0])!))
      let t = Date(), ok = await duo.set(Choice(rawValue: String(p[1]))!)
      out(["at": ms(t0), "flip": String(p[1]), "ok": ok, "took": ms(t), "now": await duo.current?.rawValue ?? "-"])
    }
  }
  var sent = 0, takes: [Double] = []
  while Date().timeIntervalSince(t0) < secs {
    let op = UUID().uuidString, began = Date()
    sent += 1
    while true {
      let asker = Task { try await Task.sleep(for: .seconds(4)); await duo.doubt() }
      defer { asker.cancel() }
      let r = try? await within(12) { try await http.call("POST", "/v1/message", Data(op.utf8)).0 }
      if r == 200 { break }
      try? await Task.sleep(for: .milliseconds(200))
    }
    let took = ms(began); takes.append(took)
    if took > 1500 { out(["at": ms(t0), "slowSend": took]) }
    try? await Task.sleep(for: .milliseconds(every))
  }
  try? await Task.sleep(for: .seconds(2))
  let (_, truth) = try await http.call("GET", "/v1/truth")
  box.done = true
  takes.sort()
  out(["median": takes[takes.count / 2], "p95": takes[takes.count * 95 / 100], "worst": takes.last!, "sent": sent, "events": box.events, "outOfOrder": box.wrong, "worstSilence": box.worst, "mb": usage().footprintMB,
    "way": await duo.current?.rawValue ?? "-", "path": chosen(await duo.connection()), "daemon": try JSONSerialization.jsonObject(with: truth)])
  watcher.cancel(); reader.cancel(); await duo.close()
}

/// Strangers, each with a fresh key, as fast as `--rate` a second says.
func runFlood(_ a: [String: String]) async throws {
  let rate = Double(a["rate"]!)!, secs = Double(a["for"]!)!, t0 = Date(), n = Seen()
  let addr = EndpointAddr(id: try EndpointId.fromString(s: a["host"]!), relayUrl: nil, addresses: [a["direct"]!])
  while Date().timeIntervalSince(t0) < secs {
    n.events += 1
    Task {
      guard let e = try? await bindEndpoint(key: nil, relays: .none, lookUp: false, serve: false) else { return }
      if let c = try? await e.connect(addr: addr, alpn: linkALPN) { n.after += 1; _ = await c.closed() }
      try? await e.close()
    }
    try? await Task.sleep(for: .seconds(1 / rate))
  }
  out(["tried": n.events, "handshakes": n.after, "secs": ms(t0) / 1000, "mb": usage().footprintMB])
}
