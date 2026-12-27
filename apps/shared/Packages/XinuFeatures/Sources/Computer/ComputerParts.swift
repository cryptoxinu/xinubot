import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// What the bot does there now, what it did, what comes next, and where else it is at work.
struct WorkPart: View {
  let model: ComputerModel
  let bot: BotFace
  let lastSteps: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.card) {
      if let site = ComputerWords.site(model.picture?.meta.origin) {
        Text(verbatim: site).font(Letters.small).foregroundStyle(Tint.text2).exactly()
          .accessibilityIdentifier("computer.site")
      }
      VStack(alignment: .leading, spacing: Space.m) {
        ForEach(Array(model.done.enumerated()), id: \.offset) { _, step in
          StepRow(Text(verbatim: step), .done, bot: bot)
        }
        if let step = model.status?.step {
          StepRow(
            Text(verbatim: step), model.status?.paused == true ? .waiting : .now,
            note: model.status?.paused == true ? Text("Paused") : nil, bot: bot
          )
          .accessibilityIdentifier("computer.step")
        }
        if let next = model.status?.next { StepRow(Text(verbatim: next), .toCome, bot: bot) }
      }
      ForEach(model.control?.also ?? [], id: \.at) { tab in
        QuietAction(to: Text("Also working: \(tab.name)"), id: "computer.also") {
          model.show(tab: tab.at)
        }
      }
      if model.isAwake, !model.isElsewhere, model.status?.work != nil {
        QuietAction(to: Text("Last steps"), id: "computer.last_steps", action: lastSteps)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// Twenty steps of the bot at most, each with a small picture. They are in the memory of the Mac and of this page.
struct LastSteps: View {
  let model: ComputerModel
  let isCovered: Bool
  let close: () -> Void

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: Space.page) {
        ForEach(model.steps.reversed()) { step in
          VStack(alignment: .leading, spacing: Space.s) {
            if let image = step.image, !isCovered {
              image.resizable().scaledToFit().clipped(to: .field).accessibilityHidden(true)
            }
            HStack(alignment: .firstTextBaseline, spacing: Space.s) {
              Text(verbatim: step.label).foregroundStyle(Tint.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
              Text(Date(millis: step.at), format: .dateTime.hour().minute())
                .foregroundStyle(Tint.text2)
            }
            .font(Letters.second)
          }
          .accessibilityElement(children: .combine)
        }
      }
      .frame(maxWidth: Size.macCard).frame(maxWidth: .infinity)
      .padding(.horizontal, Space.page).padding(.bottom, Space.xl)
    }
    .overlay {
      if model.steps.isEmpty { HeroWords(title: Text("No steps yet"), line: nil) }
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        RoundButton("Close", "xmark", id: "computer.steps.close", action: close)
        TitlePill("Last steps")
      }
      .padding(.bottom, Space.m)
    }
    .background(Tint.canvas)
    .task { model.readSteps() }
    .accessibilityElement(children: .contain).accessibilityIdentifier("computer.steps")
  }
}

/// Before a computer goes back: what of the owner's is still there. Nothing is closed that they did not say so of.
struct LookCheckSheet: View {
  let check: LookCheck
  let bot: BotFace
  let model: ComputerModel

  var body: some View {
    ZStack {
      Tint.scrim.ignoresSafeArea().accessibilityHidden(true)
      VStack(alignment: .leading, spacing: Space.card) {
        Text("Before \(bot.name) goes on").font(Letters.question).foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader)
        Text("This is still there, and \(bot.name) would see it:").font(Letters.message)
          .foregroundStyle(Tint.text2)
        ForEach(ComputerWords.left(check.why), id: \.self) { left in
          Label {
            Text(verbatim: left)
          } icon: {
            Image(systemName: "eye")
          }
          .font(Letters.message).foregroundStyle(Tint.ink)
        }
        VStack(spacing: Space.ten) {
          Pill("Close it", size: .large, id: "computer.check.close") {
            model.handBack(close: true)
          }
          Pill("Let the bot see this", .pale, size: .large, id: "computer.check.see") {
            model.handBack(see: true)
          }
          WordButton("Not yet", id: "computer.check.later") { model.keepIt() }
        }
        .frame(maxWidth: .infinity)
      }
      .padding(Space.page).ground(.card)
      .frame(maxWidth: Size.macCard).padding(Space.l)
    }
    .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
    .accessibilityIdentifier("computer.check")
  }
}
