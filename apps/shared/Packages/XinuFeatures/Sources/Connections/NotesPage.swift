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
        HeroWords(
          title: Text(verbatim: "Notes on \(choices.mac.title)").exactly(),
          line: Text("Which accounts may your bots read?"))
        Sentence(alignment: .center) {
          ForEach(choices.accounts, id: \.id) { account in
            PartPill(
              name: account.title, isOn: choices.selectedAccounts.contains(account.id),
              id: "notes.account.\(account.id)"
            ) { flow.notes?.toggleAccount(account.id) }
          }
        }
        if !choices.selectedAccounts.isEmpty { folders(choices) }
      }
    } buttons: {
      BigPill("Review access", id: "notes.review") { await flow.signNotes() }
        .disabled(flow.notes?.canGoOn != true)
      WordButton("Not now", id: "notes.later") { flow.close() }
    }
  }

  @ViewBuilder private func folders(_ choices: NotesChoices) -> some View {
    if choices.isPartial {
      Say("The Mac sent only part of the list. Choose from the folders shown or check again.")
      WordButton("Check again", id: "notes.check") { Task { await flow.check() } }
    } else {
      PartPill(
        name: "Every folder, including new ones", isOn: choices.allFolders, id: "notes.all"
      ) { flow.notes?.toggleAll() }
    }
    if !choices.allFolders {
      Say("Choose at least one folder in each account. Pick subfolders separately.")
      ForEach(choices.accounts, id: \.id) { account in
        if choices.selectedAccounts.contains(account.id) {
          Say(account.title, colour: Tint.ink).accessibilityAddTraits(.isHeader)
          let folders = choices.folders(in: account.id)
          if folders.isEmpty {
            Say("No folders were found here.", font: Letters.second)
          } else {
            Sentence(alignment: .center) {
              ForEach(folders, id: \.id) { folder in
                PartPill(
                  name: folder.title, isOn: choices.selectedFolders.contains(folder.id),
                  id: "notes.folder.\(folder.id)"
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
