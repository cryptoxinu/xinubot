import HelperCore

/// The rows of this build with their fixed words, in the order of R-196, point 5.
extension PermissionRow {
  public static let notifications = PermissionRow(
    id: "notifications", title: "Notices on this Mac",
    why: "Tells you here when Xinu Bot stops or a date is near.",
    without: "Your phone and the Health window still say it.",
    symbol: "bell", order: 10, settings: "Notifications")

  public static let login = PermissionRow(
    id: "login", title: "Start at login",
    why: "Xinu Bot comes back by itself after a restart of this Mac.",
    without: "You open Xinu Host yourself after every restart.",
    symbol: "power", order: 20, settings: "General, Login Items & Extensions")

  public static let accessibility = PermissionRow(
    id: "accessibility", title: "Pointer and keyboard",
    why: "Lets a bot click and type in the apps of this account.",
    without: "Bots still use their own browser and your files.",
    symbol: "cursorarrow", order: 30, namespace: "desktop",
    settings: "Privacy & Security, Accessibility", needsRestart: true)

  public static let screen = PermissionRow(
    id: "screen", title: "The screen",
    why: "Lets a bot see the apps of this account, so that it knows where to click.",
    without: "Bots still use their own browser and your files.",
    symbol: "display", order: 40, namespace: "desktop",
    settings: "Privacy & Security, Screen & System Audio Recording", needsRestart: true)

  public static let folders = PermissionRow(
    id: "folders", title: "Folders you pick",
    why: "Lets bots work with the files in the folders you choose, and in no other.",
    without: "Bots still have a folder of their own.",
    symbol: "folder", order: 50, namespace: "files",
    settings: "Privacy & Security, Files & Folders")

  public static let calendars = PermissionRow(
    id: "calendars", title: "Calendars",
    why: "Reads your calendar, and adds what you ask for.",
    without: "Bots do not know your day unless you tell them.",
    symbol: "calendar", order: 60, namespace: "apple.calendar",
    settings: "Privacy & Security, Calendars")

  public static let reminders = PermissionRow(
    id: "reminders", title: "Reminders",
    why: "Reads your reminders, and adds or ticks off what you ask for.",
    without: "Bots still remind you in their own chat.",
    symbol: "checklist", order: 70, namespace: "apple.reminders",
    settings: "Privacy & Security, Reminders")

  public static let contacts = PermissionRow(
    id: "contacts", title: "Contacts",
    why: "Finds the address of a person you name.",
    without: "You say the address yourself.",
    symbol: "person.crop.circle", order: 80, namespace: "apple.contacts",
    settings: "Privacy & Security, Contacts")

  /// R-196 does not name it. It stands with the other apps, before what is set by hand.
  public static let notes = PermissionRow(
    id: "notes", title: "Notes",
    why: "Reads your notes, and writes the ones you ask for.",
    without: "Bots still keep notes of their own.",
    symbol: "note.text", order: 90, namespace: "apple.notes",
    settings: "Privacy & Security, Automation")

  public static let fullDisk = PermissionRow(
    id: "full_disk", title: "Full Disk Access",
    why:
      "Lets Xinu Host read your texts. macOS has no smaller permission for that, and this one opens your other "
      + "files to Xinu Host too.",
    without: "Everything but texts.",
    symbol: "internaldrive", order: 200, namespace: "apple.messages",
    settings: "Privacy & Security, Full Disk Access", manual: true)

  /// macOS has no question for these. Xinu Host asks for a finger or the password.
  public static let backup = PermissionRow(
    id: "backup", title: "Backup folder",
    why: "Keeps the encrypted copies of Xinu Bot in the folder you choose.",
    without: "Without a copy, what is on this Mac is all there is.",
    symbol: "externaldrive", order: 110, namespace: "backup", settings: nil)

  public static let passwords = PermissionRow(
    id: "passwords", title: "Passwords for websites",
    why: "Fills in a password you saved, on the site it belongs to. No bot sees it.",
    without: "You sign in yourself where a site asks.",
    symbol: "key", order: 120, namespace: "cred", settings: nil)

  public static let otherMacs = PermissionRow(
    id: "node", title: "Other Macs",
    why: "Lets bots work on another Mac that you join to this one.",
    without: "Bots work on this Mac only.",
    symbol: "macmini", order: 130, namespace: "node", settings: nil)

  public static let textGrants = PermissionRow(
    id: "text_grants", title: "Texts without asking each time",
    why: "Lets a permission you signed for one person send texts to them.",
    without: "Every text waits for your yes.",
    symbol: "message", order: 140, namespace: Switches.textGrants, settings: nil)

  public static let all = [
    notifications, login, accessibility, screen, folders, calendars, reminders, contacts, notes,
    backup, passwords, otherMacs, textGrants, fullDisk,
  ]
}
