# Apple's Notes from a sandboxed Mac app

Public result for R-640. 2026-12-27, on a Mac of GitHub's (Apple chip, macOS 27.0.1, Notes 4.13), with notes that are made
up. No account, name or note of anybody was used, and no Mac with notes on it was touched.

**Answer.** Yes, for notes that are the owner's alone. A sandboxed, signed app lists the folders, reads a note and makes one,
once the owner has said yes to one question of macOS. It takes an entitlement that Apple calls a temporary exception. **No**
script can prove that a folder is the owner's alone or see who reads it. A shared note was not seen: **unknown**.

## Point by point

| Question | | What was seen |
|---|---|---|
| May a sandboxed, signed app ask for the folders | **Yes** | With the two entitlements below, and after the question |
| Read one note | **Yes** | Its text, or its body as HTML |
| Make one | **Yes** | In a folder that is named by its id |
| A locked note, closed | **Its title only** | `password protected` is yes; name, `shared` and date of change come. Text and body come back **empty, without an error** |
| A locked note that is open in Notes at that moment | **Everything** | `password protected` is yes just the same, and the whole text is handed out |
| A shared note | **Unknown** | It needs an iCloud account, and a runner has none |
| 5,000 notes | **Fast enough** | Below |

## A locked note

One note was locked at the window of Notes with a password of its own, and read twice: while it was still open, and after
Notes had been ended and started again.

- **The mark is asked first, each time.** At yes no text is asked for, since an open one would give it all. The lock guards
  the text from a script only while the note is closed.
- **Empty is not "nothing in it".** With the mark at yes, the words for the owner are "This note is locked", never "it is empty".
- **An id does not outlive the lock for certain.** The id that the note had when it was made gave -1728 after it was locked and
  Notes was started again, while the note stood there under its name. Which of the two changed it was not seen. A note that is
  not found by its id is therefore **unknown**, not gone.
- Only a password of its own was tried. A lock with the password of the Mac was not seen.

## Which entitlement, and what macOS asks

The app was signed with a certificate made on the runner, with the hardened runtime, and started as macOS starts an app.

| Entitlements beside the sandbox | What came |
|---|---|
| None, or `com.apple.security.automation.apple-events` alone | -600, "Application isn't running", though it ran. No question |
| `automation.apple-events` and `scripting-targets` with the one group that Notes offers (`com.apple.Notes.openlocation`) | The question comes, and after "Allow" every request is still refused: -10004, "privilege violation" |
| `com.apple.security.temporary-exception.apple-events` with `com.apple.Notes`, alone | -1743 at once, without a question |
| **`automation.apple-events` and that exception** | **The question comes, and after "Allow" it works** |

Two entitlements, then, and `NSAppleEventsUsageDescription` in the Info.plist: its words stand in the question. Apple's page
on these exceptions names this one for an app that has no fitting groups (developer.apple.com, archive, "App Sandbox
Temporary Exception Entitlements"). Xinu Bot for the Mac goes out with a Developer ID, so no review of the App Store judges
it. L35 lists the entitlements of that app as the only ones, so its list needs a line.

- **The question:** "“…” wants access to control “Notes”. Allowing control will provide access to documents and data in
  “Notes”, and to perform actions within that app." It gives the whole of Notes, never one folder. The folders that the owner
  names are kept by our own code alone.
- **When:** once, at the first real request, and Notes must be running. While it does not run, macOS cannot even say whether
  the permission is there (-600).
- **After "Don't Allow":** -1743 at once at every later request, and no second question. The owner changes it in System
  Settings, Privacy & Security, Automation.
- **After an update:** a new version with the same signer was not asked again.
- That it can be answered on a runner was seen: the button was pressed at its window by a script. The list of permissions was
  never written to. On that runner System Integrity Protection is off, so a real Mac may be stricter: **unknown**.

## Who can read a folder

| Question | | What was seen |
|---|---|---|
| Can a script learn for certain that a folder is the owner's alone | **No** | A folder tells `name`, `id`, `shared` and `container`, and nothing else. An account tells `name`, `id`, `upgraded` and its default folder |
| Does it see a list of readers, or an owner | **No** | There is none, in the dictionary or in the answer |
| Does it see that a shared folder has gained a reader | **No** | `shared` is yes before and after, and a folder has no time of change. By the dictionary; not seen with a real one |
| Does it see that a folder is renamed | **Yes** | The name is another and the id is the same |
| Does `shared` turn to yes at the first sharing, and in a folder within a shared one | **Unknown** | Only "no" was seen, on folders that were never shared |

**So:** `shared` = yes means a group. `shared` = no is what Notes says and no proof. An account that is only on this Mac
("On My Mac") cannot be told for certain either, as its name can be changed and nothing else marks it. In a shared folder a
bot does not write by itself: it hands over the text with the share sheet, as nobody could show the owner who will read it.

## Where a note lands

| Question | | What was seen |
|---|---|---|
| Lasting ids for account, folder and note | **Yes, on one Mac** | `x-coredata://<store>/ICFolder/p5`. The folder kept it when it was renamed; notes that are not locked kept it over a new start of Notes. The store is that Mac's own copy, so another Mac is expected to give another id, and so may a new set-up: **not seen** |
| Can they be read right before | **Yes** | Id, name and `shared` in 6 to 24 ms |
| Is what was read still true when the note is made | **Not certain** | They are two requests. A change that comes from iCloud in between is not seen |
| A folder that is gone | **Safe** | Its id gives -1728 and nothing is made |
| Does making a note give its id | **Yes** | Two notes with the same words had two ids. By its id the folder of a note is told too |
| Can this one creation be found if the answer is lost | **Only by a mark that can be seen** | Of the marks in a body a link and plain text stay. A comment, an `id` and a `data-` field are taken out. Without a mark it is unknown, and it is not made again |

- A folder is addressed by its id. Its name is no address: it can be changed and be there twice.
- A note in "Recently Deleted" still answers by its id, with its text. That folder is listed among the others, under a name
  that follows the language, so a note that was thrown away is told by its folder's id and not by an error.
- With `name` and `body` both given, the first line stood there twice. The body alone is enough.
- The folder of a note has to be fetched first (`set c to container of note id …`, then `id of c`); in one go it is -1700.

## 5,000 notes

5,006 notes of about 590 letters each. The second column is after a new start of Notes.

| Request | | |
|---|---|---|
| All names | 120 ms | 135 ms |
| All ids | 187 ms | 145 ms |
| All dates of change | 161 ms | 93 ms |
| Search in the names | 208 ms | 136 ms |
| Search in the texts | 333 ms | 685 ms |
| All texts, 2.9 MB | 248 ms | 193 ms |
| One text by its id | 184 ms | 179 ms |

Speed is no reason to keep a copy. Asking note by note is: seven notes with three fields each took 362 ms, so lists are asked
for as a whole. Making one took 35 ms at first and about 240 ms with 5,000 there. Long notes, pictures and a Mac that is
still fetching from iCloud were not measured.

## The runs

| Run | What it shows |
|---|---|
| 52144452509 | The entitlements, the question both ways, folders, reading, making, ids, marks, 5,000 notes |
| 52148669564 | `scripting-targets` after "Allow", the folder of a note, what is thrown away |
| 52187932761 | The locked note, open and closed |
| 52151713399, 52156416540, 52168156506 | The way there at the window of Notes. No note was locked yet |
| 52141238230, 52142879855 | Red: faults of the script, before Notes was asked anything |

The scripts are in `spikes/Notes`.

## What waits for the owner

On their own Mac, signed in to iCloud, with a test folder "Trial" and nothing private in it. About ten minutes, once the
connection is built, or with a signed copy of the small app of `spikes/Notes`:

1. Say yes to macOS's question. Does the list of folders come?
2. Lock a note with the words "green kettle". Ask for it: only its title may come. Open it in Notes and ask again: still only
   its title.
3. Share "Trial" with a second person. Is it now "shared"? And a folder inside it, and a note in it?
4. Add a third person. Nothing should look different; if something does, this page is wrong.
5. Stop sharing. Does "shared" go back to no?

## What follows

- The connection asks for `password protected` first and, at yes, asks for no text at all.
- **The connection can be built** (L23, on the way of L91b): search, read and make, in folders that say they are not shared.
- The share sheet is the way for a shared folder, for one of which `shared` cannot be read, and for a note that exists.
- An answer that was lost leaves the note **unknown**. If that is too weak, the note carries a short visible line or link with
  the number of the act; that is a choice for the desk.
- The desk rules whether "Notes says that it is not shared" is enough to write without a question. By R-269, as unknown counts
  as shared, it is not proof.
