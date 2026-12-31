import SwiftUI
import XinuWrist

/// The list of the bots, and one small talk with each.
struct WristPages: View {
  let model: WristModel
  @Environment(\.scenePhase) private var scene
  @Environment(\.isLuminanceReduced) private var isDimmed

  private var isSeen: Bool { scene == .active && !isDimmed }

  var body: some View {
    // It stays under the cover, so that nothing that is being said is lost.
    BotList(model: model)
      .opacity(model.phase == .open ? 1 : 0)
      .accessibilityHidden(model.phase != .open)
      .allowsHitTesting(model.phase == .open)
      .overlay { if model.phase != .open { Cover(model: model) } }
      .onChange(of: isSeen, initial: true) {
        if isSeen { Task { await model.appeared() } } else { model.covered() }
      }
  }
}

/// Names nobody and nothing.
private struct Cover: View {
  let model: WristModel

  var body: some View {
    if model.phase == .notWorn {
      ScrollView {
        VStack(spacing: WristSize.parts) {
          Image(systemName: "lock.fill")
          Text("Put your Watch on and unlock it").font(.headline)
          Text("It needs a passcode, so that only you see your bots.")
            .font(.footnote).foregroundStyle(.secondary)
          Button("Unlock") { Task { await model.unlock() } }
        }
        .multilineTextAlignment(.center)
      }
    } else {
      Text("Xinu Bot").font(.headline)
    }
  }
}

private struct BotList: View {
  let model: WristModel

  var body: some View {
    NavigationStack {
      List(model.book?.bots ?? []) { bot in
        NavigationLink(value: bot.slug) {
          VStack(alignment: .leading, spacing: WristSize.lines) {
            Text(bot.name).font(.headline).lineLimit(1)
            if let last = line(of: bot) {
              Text(last).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
            }
          }
        }
      }
      .overlay { if model.book?.bots.isEmpty != false { nothing } }
      .navigationTitle("Bots")
      .navigationDestination(for: String.self) { TalkPage(model: model, slug: $0) }
    }
  }

  private func line(of bot: WristBot) -> String? {
    if model.waiting(for: bot.slug).contains(where: { $0.place == .back }) { return "Not sent" }
    return model.status(of: bot.slug) ?? bot.talk?.lines.last?.text
  }

  private var nothing: some View {
    ContentUnavailableView(
      model.book?.isPaired == true ? "No bots yet" : "Open Xinu Bot on your iPhone",
      systemImage: "iphone",
      description: Text(
        model.book?.isPaired == true
          ? "Make your first one on your iPhone." : "Your bots come here from there."))
  }
}

private struct TalkPage: View {
  let model: WristModel
  let slug: String
  private static let end = "end"

  private var bot: WristBot? { model.bot(slug) }
  private var lines: [WristLine] { bot?.talk?.lines ?? [] }

  var body: some View {
    ScrollViewReader { page in
      ScrollView {
        VStack(alignment: .leading, spacing: WristSize.parts) {
          ForEach(lines) { Line(text: $0.text, isOwners: $0.isOwners) }
          ForEach(model.waiting(for: slug)) { words in
            Line(text: words.saying.words, isOwners: true).opacity(WristSize.waiting)
            if words.place == .back { Back(model: model, words: words) }
          }
          if let status = model.status(of: slug) {
            Text(status).font(.footnote).foregroundStyle(.secondary)
          }
          if let trouble = model.trouble {
            Text(trouble).font(.footnote).foregroundStyle(.orange)
          }
          TextFieldLink(prompt: Text("Say something")) {
            Label("Answer", systemImage: "mic.fill")
          } onSubmit: {
            say($0)
          }
          .id(Self.end)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .onAppear { page.scrollTo(Self.end, anchor: .bottom) }
      .onChange(of: lines.last?.id) { withAnimation { page.scrollTo(Self.end, anchor: .bottom) } }
    }
    .navigationTitle(bot?.name ?? "")
    .onChange(of: model.phase, initial: true) { if model.phase == .open { model.follow(slug) } }
    .onDisappear { model.left() }
  }

  private func say(_ words: String) { Task { await model.say(words, to: slug) } }
}

/// Below words that came to nothing: why, and what the owner can do.
private struct Back: View {
  let model: WristModel
  let words: WaitingWords

  var body: some View {
    if let why = words.why { Text(why).font(.footnote).foregroundStyle(.orange) }
    Button("Send again") { Task { await model.again(words.id) } }
    Button("Delete", role: .destructive) { Task { await model.delete(words.id) } }
  }
}

private struct Line: View {
  let text: String
  let isOwners: Bool

  var body: some View {
    Text(text).font(.body)
      .padding(.horizontal, isOwners ? WristSize.beside : 0)
      .padding(.vertical, isOwners ? WristSize.above : 0)
      .background(
        isOwners
          ? AnyShapeStyle(TintShapeStyle().opacity(WristSize.ground)) : AnyShapeStyle(Color.clear),
        in: .rect(cornerRadius: WristSize.corner)
      )
      .frame(maxWidth: .infinity, alignment: isOwners ? .trailing : .leading)
      .accessibilityLabel(isOwners ? "You: \(text)" : text)
  }
}
