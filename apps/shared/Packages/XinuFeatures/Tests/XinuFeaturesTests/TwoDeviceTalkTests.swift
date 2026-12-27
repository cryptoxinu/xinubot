import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSpeech
import XinuStore
import XinuSync

@testable import XinuFeatures

/// The phone and the Mac of one owner, each with its own store and its own line to the same daemon.
@MainActor
private final class Pair {
  let phone: Booth
  let mac: Booth

  init() async throws {
    let demo = try await Demo(.talks, pace: .milliseconds(1))
    phone = try await Booth(demo)
    mac = try await Booth(Demo(.talks, beside: demo, biometry: .touchID))
    #expect(phone.model.id == mac.model.id && phone.workspace !== mac.workspace)
  }
  func leave() { for booth in [phone, mac] { booth.leave() } }

  /// What each of them does now the other learns only when the line is back.
  func apart(_ work: () async throws -> Void) async throws {
    await phone.demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("both are alone") {
      !self.phone.workspace.link.isLive && !self.mac.workspace.link.isLive
    }
    try await work()
    for booth in [phone, mac] {
      try await eventually("it is kept") { try await booth.kept() == booth.model.text }
    }
    await phone.demo.daemon.turn { $0.unreachable = nil }
  }
}

extension Booth {
  fileprivate func kept() async throws -> String {
    try await workspace.store.composer(model.id).text.text
  }
  /// The requests that have this in their body or their path.
  fileprivate func seen(_ words: String) async -> [String] {
    await demo.daemon.seen.filter {
      $0.path.contains(words) || String(decoding: $0.body, as: UTF8.self).contains(words)
    }.map(\.path)
  }
  /// What the daemon has as unsent in this talk.
  fileprivate func unsent() async throws -> String? {
    guard let value = await demo.daemon.state["unsent:\(model.id)"]?.value, value != .null else {
      return nil
    }
    return try JSONDecoder().decode(UnsentText.self, from: JSONEncoder().encode(value)).text
  }
}

@MainActor @Suite struct DictationRevisionTests {
  @Test func bothTextsStayWhenOneDictatesWhileTheOtherTypes() async throws {
    let pair = try await Pair()
    defer { pair.leave() }
    let (phone, mac) = (pair.phone, pair.mac)
    try await pair.apart {
      try await phone.say("two tickets")
      mac.model.text = "For Friday"
    }
    // Whoever came second is shown what the first one wrote.
    try await eventually("one of them has both") {
      phone.model.composer.other != nil || mac.model.composer.other != nil
    }
    #expect(phone.model.text == "two tickets" && mac.model.text == "For Friday")
    let (second, first) = phone.model.composer.other != nil ? (phone, mac) : (mac, phone)
    #expect(second.model.composer.other?.text == first.model.text)
    #expect(try await first.unsent() == first.model.text)
  }

  @Test func wordsSpokenLaterStandBehindWhatTheOtherDeviceWrote() async throws {
    let pair = try await Pair()
    defer { pair.leave() }
    let (phone, mac) = (pair.phone, pair.mac)
    phone.voice.settings.values.sendOnRelease = true
    phone.voice.talk.toggle()
    try await eventually("it listens") { phone.voice.talk.state == .listening }
    mac.model.text = "For Friday:"
    try await eventually("it is here") { phone.model.text == "For Friday:" }
    phone.input.hears("two tickets")
    try await eventually("it is kept") { try await phone.aside() == "two tickets" }
    phone.voice.talk.toggle()
    try await eventually("both") { phone.model.text == "For Friday: two tickets" }
    #expect(!phone.voice.talk.isLeaving, "it is not all theirs from here")
    try await eventually("and there") { mac.model.text == "For Friday: two tickets" }
    #expect(phone.model.composer.other == nil && mac.model.composer.other == nil)
  }

  @Test func sendTakesOnlyTheTextThatItWasMadeFrom() async throws {
    let pair = try await Pair()
    defer { pair.leave() }
    let (phone, mac) = (pair.phone, pair.mac)
    let before = await phone.said().count
    try await phone.say("two tickets")
    try await eventually("it is on the other") { mac.model.text == "two tickets" }
    try await pair.apart {
      mac.model.text = "two tickets by the window"
      await phone.model.send()
      #expect(phone.model.text.isEmpty)
    }
    try await eventually("it went") { await phone.said().count == before + 1 }
    #expect(
      await phone.said().last?.blocks == [
        .text(TextBlock(text: "two tickets", inputKind: .spoken))
      ])
    let newer = "two tickets by the window"
    try await eventually("the newer words stay") { try await mac.unsent() == newer }
    try await eventually("and are on both") {
      phone.model.text == newer && mac.model.text == newer
    }
    #expect(await phone.said().count == before + 1)
  }

  /// Words that were typed on the Mac are not spoken ones because something else was spoken here before.
  @Test func whoeverTakesTheOtherTextSendsItAsTyped() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let daemon = booth.demo.daemon
    await daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("the line is gone") { !booth.workspace.link.isLive }
    try await booth.say("two tickets")
    try await eventually("it is kept") { try await booth.kept() == "two tickets" }
    let typed = try JSONDecoder().decode(
      JSONValue.self,
      from: JSONEncoder().encode(UnsentText(text: "For Friday", ranges: [], attachments: [])))
    await daemon.store("unsent:\(booth.model.id)", typed, "dev_other")
    await daemon.turn { $0.unreachable = nil }
    try await eventually("both are here") { booth.model.composer.other?.text == "For Friday" }
    #expect(booth.model.composer.isSpoken)
    booth.model.composer.settle(useOther: true)
    #expect(booth.model.text == "For Friday")
    #expect(!booth.model.composer.isSpoken, "nobody spoke these words here")
  }
}

@MainActor @Suite struct TwoDeviceTalkTests {
  @Test func aReplyIsReadOnlyWhereTheTurnWasSpoken() async throws {
    let pair = try await Pair()
    defer { pair.leave() }
    let (phone, mac) = (pair.phone, pair.mac)
    for booth in [phone, mac] { booth.voice.reads(.always) }
    try await phone.say("The boat at noon")
    await phone.model.send()
    let answer = "Noted: The boat at noon"
    try await eventually("both have it") {
      for booth in [phone, mac] { booth.voice.hear() }
      return phone.reply(answer) && mac.reply(answer)
    }
    for booth in [phone, mac] { booth.voice.hear() }
    try await eventually("it is read") { phone.output.said == [answer] }
    #expect(mac.output.said.isEmpty && !mac.voice.asksToRead)

    // And the other way round.
    try await mac.say("The ferry at six")
    await mac.model.send()
    try await eventually("it is read there") {
      for booth in [phone, mac] { booth.voice.hear() }
      return phone.reply("Noted: The ferry at six")
        && mac.output.said == ["Noted: The ferry at six"]
    }
    #expect(phone.output.said == [answer])
  }

  @Test func wordsInReviewAreUnsentWordsOnTheOther() async throws {
    let pair = try await Pair()
    defer { pair.leave() }
    let (phone, mac) = (pair.phone, pair.mac)
    let before = await phone.said().count
    try await phone.say("The boat at noon")
    try await eventually("it is on the other") { mac.model.text == "The boat at noon" }
    #expect(phone.model.text == "The boat at noon")
    #expect(await phone.said().count == before, "nothing goes by itself")
    #expect(!mac.voice.talk.state.isHearing && !mac.input.isOn)
    await mac.model.send()
    try await eventually("it went once") { await phone.said().count == before + 1 }
    try await eventually("and is gone from both") {
      phone.model.text.isEmpty && mac.model.text.isEmpty
    }
  }

  /// Longer than the pause after which typed words go to the other devices.
  @Test(arguments: [true, false])
  func untilTheTurnIsOverNothingOfItLeavesTheDevice(isCancelled: Bool) async throws {
    let pair = try await Pair()
    defer { pair.leave() }
    let (phone, mac) = (pair.phone, pair.mac)
    phone.voice.talk.toggle()
    try await eventually("it listens") { phone.voice.talk.state == .listening }
    phone.input.hears("The boat", " at moon")
    try await eventually("it is kept") { try await phone.aside() == "The boat" }
    try await Task.sleep(for: .milliseconds(1500))
    #expect(phone.model.text.isEmpty && mac.model.text.isEmpty)
    #expect(await phone.seen("boat").isEmpty)
    if isCancelled {
      phone.voice.talk.cancel()
      try await eventually("it is gone") { try await phone.aside().isEmpty }
      try await Task.sleep(for: .milliseconds(1500))
      #expect(await phone.seen("boat").isEmpty)
    } else {
      phone.input.hears("The boat at noon")
      try await eventually("it is heard") { phone.voice.talk.heard.stable == "The boat at noon" }
      phone.voice.talk.toggle()
      try await eventually("it is on the other") { mac.model.text == "The boat at noon" }
    }
    #expect(await phone.seen("moon").isEmpty)
    #expect(await phone.seen("dictated:").isEmpty)
  }
}
