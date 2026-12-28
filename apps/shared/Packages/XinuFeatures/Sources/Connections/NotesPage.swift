import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// The owner can name folders before the first signature, including when the guide opens again.
struct NotesPage: View {
  let flow: ConnectionFlow

  var body: some View {
    AskSheet {
      VaultFace(service: flow.name)
      if let choices = flow.notes {
        if choices.isPartial {
          HeroWords(
            title: Text(verbatim: "Notes on \(choices.mac.title)").exactly(),
            line: Text("The Mac sent only part of the list."))
          Say("Check again when the full list is available so you can tell similar names apart.")
        } else {
          HeroWords(
            title: Text(verbatim: "Notes on \(choices.mac.title)").exactly(),
            line: Text("Which accounts may your bots read?"))
          if !choices.accounts.isEmpty {
            Sentence(alignment: .center) {
              ForEach(Array(choices.accounts.enumerated()), id: \.element.id) { index, account in
                PartPill(
                  name: account.title, isOn: choices.selectedAccounts.contains(account.id),
                  id: "notes.account.\(index)"
                ) { flow.notes?.toggleAccount(account.id) }
              }
            }
          }
          if !choices.unavailableAccounts.isEmpty {
            Say(
              "These account names look alike. Give the accounts distinct names on your Mac, then check again."
            )
            Say(choices.unavailableAccounts.joined(separator: ", "), colour: Tint.ink)
          }
          if !choices.selectedAccounts.isEmpty { folders(choices) }
        }
        if choices.needsCheck {
          WordButton("Check again", id: "notes.check") { Task { await flow.check() } }
        }
      }
    } buttons: {
      BigPill("Review access", id: "notes.review") { await flow.signNotes() }
        .disabled(flow.notes?.canGoOn != true)
      WordButton("Not now", id: "notes.later") { flow.close() }
    }
  }

  @ViewBuilder private func folders(_ choices: NotesChoices) -> some View {
    PartPill(
      name: "Every folder, including new ones", isOn: choices.allFolders, id: "notes.all"
    ) { flow.notes?.toggleAll() }
    if !choices.allFolders {
      Say("Choose at least one folder in each account. Pick subfolders separately.")
      ForEach(Array(choices.accounts.enumerated()), id: \.element.id) { number, account in
        if choices.selectedAccounts.contains(account.id) {
          Say(account.title, colour: Tint.ink).accessibilityAddTraits(.isHeader)
          let folders = choices.folders(in: account.id)
          let unavailable = choices.unavailable(in: account.id)
          if !unavailable.isEmpty {
            Say(
              "These folders can’t be chosen separately. Give them distinct short names in Notes on your Mac, then check again."
            )
            Say(unavailable.joined(separator: ", "), colour: Tint.ink)
          }
          if folders.isEmpty && unavailable.isEmpty {
            Say("No folders were found here.", font: Letters.second)
          } else if !folders.isEmpty {
            Sentence(alignment: .center) {
              ForEach(Array(folders.enumerated()), id: \.element.id) { index, folder in
                PartPill(
                  name: folder.title, isOn: choices.selectedFolders.contains(folder.id),
                  id: "notes.folder.\(number).\(index)"
                ) { flow.notes?.toggleFolder(folder.id) }
              }
            }
          }
        }
      }
      if choices.isTooMuch { Say("Choose up to 50 folders.", colour: Tint.danger) }
    }
    Say("Recently Deleted stays private. Your bots can’t change notes.", font: Letters.second)
  }
}
