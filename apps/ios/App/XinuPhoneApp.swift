import AppIntents
import BackgroundTasks
import SwiftUI
import XinuCards
import XinuCompat
import XinuFeatures
import XinuLink
import XinuPlatform
import XinuSecurity
import XinuShared
import XinuSync

@main
struct XinuPhoneApp: App {
  static let title = "Xinu Bot"
  /// The files of a message go on while the app is away, under this name in the system.
  static let uploads = "xinu-bot.uploads"

  @UIApplicationDelegateAdaptor(PhoneDelegate.self) private var phone
  @Environment(\.scenePhase) private var scene

  var body: some Scene {
    WindowGroup {
      #if DEBUG
        if let start = DemoStart.asked {
          DemoRoot(start: start)
        } else {
          root
        }
      #else
        root
      #endif
    }
    .onChange(of: scene) {
      if scene == .active { phone.cameToFront() }
      guard scene == .background else { return }
      phone.wentAway()
      phone.leavesHouse()
      PhoneDelegate.askForRefresh()
      // Siri knows the bots and the things at home by the names that they have now, and none after this phone was unpaired.
      BotShortcuts.updateAppShortcutParameters()
    }
    .backgroundTask(.appRefresh(PhoneDelegate.refresh)) { await phone.refreshed() }
    // The system wakes the app when the last file is up, for the message that waits for it.
    .backgroundTask(.urlSession(Self.uploads)) { await phone.client.filesArrived() }
  }

  private var root: some View {
    AppView(client: phone.client, scanner: scanner)
      .environment(\.newDevices, PhonePairing.ofThisBuild)
      .modifier(ShareLayer(desk: phone.shares, client: phone.client))
      // SwiftUI can see two open workspaces in a row, without drawing the closed phase between them.
      .onChange(of: phone.follows.connection, initial: true) { phone.cameToFront() }
      .environment(\.runFollower, phone.follows.follower)
      .environment(\.hasWidgets, SharedFolder.standard != nil)
      .environment(\.attachmentSources, .phone)
      .environment(\.talkGear, .phone)
      .modifier(PlaceChoice(isOpen: phone.isOpen))
  }

  private var scanner: CodeScanner {
    #if DEBUG && targetEnvironment(simulator)
      // The simulator has no camera, so `pnpm try` hands over the text of its code.
      if let code = ProcessInfo.processInfo.environment["XINU_CODE"] {
        return CodeScanner { found in Color.clear.task { found(code) } }
      }
    #endif
    return CodeScanner { CodeCamera(found: $0) }
  }
}

private struct PlaceChoice: ViewModifier {
  let isOpen: Bool
  @Bindable var phone = PhoneBoundaries.shared
  func body(content: Content) -> some View {
    content.alert(
      "Where is " + (phone.asking ?? "this place") + "?",
      isPresented: Binding(get: { isOpen && phone.asking != nil }, set: { _ in })
    ) {
      TextField("Address", text: $phone.address)
      Button("Set reminder") { Task { await phone.confirm() } }
      Button("Later", role: .cancel) { phone.later() }
    } message: {
      Text(
        phone.retry
          ? "I couldn’t set this place. Check the address and allow location and notifications."
          : "Apple Maps will look up this address. Your phone will alert you here.")
    }
  }
}

/// Lives from the start of the app, also when the system only woke it for a notice and no screen is there.
@MainActor
final class PhoneDelegate: NSObject, UIApplicationDelegate {
  let client: Client
  let shares: ShareDesk
  let surfaces: SurfaceDesk
  let follows: FollowDesk
  /// Nil in a build without the app for the Watch.
  private let watch: (line: WatchLine, desk: WatchDesk)?
  private let notifier: PhoneNotifier
  private let reader: PushReader
  private let catalog = Catalog(registrations)
  private let desk: NoticeDesk

  override init() {
    #if DEBUG && targetEnvironment(simulator)
      // An unsigned build has no Keychain of its own, and only a development daemon accepts its software keys.
      let identities: any IdentityStore = MemoryIdentityStore()
      let keys: any KeyVault = SoftwareVault()
    #else
      let identities: any IdentityStore = KeychainIdentityStore(
        service: PhoneKeychain.service, group: PhoneKeychain.shared)
      let keys: any KeyVault = EnclaveVault(
        service: PhoneKeychain.service, shared: PhoneKeychain.shared)
    #endif
    reader = PushReader(identities: identities, keys: keys)
    notifier = PhoneNotifier(reader: reader)
    let alarms = PhoneAlarms(
      records: KeychainAlarmRecords(service: PhoneKeychain.service, group: PhoneKeychain.shared),
      answer: { [notifier] in await notifier.answer($0) })
    // The system starts the app for a button of an alarm, also when no screen is there.
    AppDependencyManager.shared.add(dependency: alarms)
    let carrier = UploadCarrier(background: (XinuPhoneApp.uploads, PhoneVault.waiting))
    let session = PhoneSession()
    client = Client(
      platform: Platform(
        keys: keys, mirror: PhoneVault(folder: PhoneVault.standard), notifier: notifier,
        links: PhoneLinks(), session: session, buildEnds: BuildPaper.ends(of: .main),
        whereabouts: PhoneWhereabouts(), alarms: alarms,
        shelf: PhoneShelf(folder: PhoneShelf.standard), health: PhoneHealth(),
        home: HomeWatch(
          region: PhoneRegion(), records: KeychainHomeRecords(service: PhoneKeychain.service))),
      identities: identities, carrier: carrier, transport: AppWays.standard(carrier))
    desk = NoticeDesk(client: client, catalog: catalog)
    shares = ShareDesk(
      client: client, folder: SharedFolder.standard, identities: identities, keys: keys)
    surfaces = SurfaceDesk(client: client, folder: SharedFolder.standard)
    follows = FollowDesk(client: client)
    if let line = WatchLine.standard(on: session) {
      watch = (
        line, WatchDesk(client: client, hasWatch: { line.hasWatch }, show: { try line.show($0) })
      )
    } else {
      watch = nil
    }
    super.init()
    // "Take over" on the lock screen. The page of that call opens, and puts the owner on the line.
    TakenCall.shared.listen { [client] call in
      CallCommand.shared.takeOver(call)
      client.destination = .call(call)
    }
    #if SURFACES
      // The system can start the app for an intent alone, and looks for this before any screen is there.
      let intents = IntentDesk(client: client, shares: shares)
      AppDependencyManager.shared.add(dependency: intents)
    #endif
    let door = HouseDoor(client: client, surfaces: surfaces)
    AppDependencyManager.shared.add(dependency: door)
  }

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    if DayServices.enabled { PhoneBoundaries.shared.resume() }
    desk.open()
    openWatch()
    // The system starts the app when its owner leaves or comes home, and tells it only when this listens.
    client.home?.open()
    return true
  }

  func application(
    _ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data
  ) { notifier.registered(.success(token)) }

  func application(
    _ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error
  ) { notifier.registered(.failure(error)) }

  /// The system can start the app for the Watch alone.
  private func openWatch() {
    guard let (line, desk) = watch else { return }
    line.answers = { await desk.answer($0) }
    line.takes = { await desk.take($0) }
    line.appeared = { Task { await desk.write() } }
    line.open()
  }

  /// The name that `Info.plist` has for it.
  nonisolated static let refresh = "\(Bundle.main.bundleIdentifier ?? "").refresh"
  /// The system chooses the moment, not before this.
  private nonisolated static let refreshPause: TimeInterval = 4 * 60 * 60

  /// What the phone holds for the time without a network is read again now and then, also when nobody opens the app.
  static func askForRefresh() {
    // The system may take its time to answer, so the screen does not wait for it.
    Task.detached(priority: .utility) {
      let request = BGAppRefreshTaskRequest(identifier: refresh)
      request.earliestBeginDate = Date(timeIntervalSinceNow: refreshPause)
      // It throws where the owner switched this off, and in the simulator. Then the app does it when it is opened.
      try? await BGTaskScheduler.shared.submitTaskRequest(request)
    }
  }

  func refreshed() async {
    Self.askForRefresh()
    await client.home?.look().value
    await wake()
  }

  private func wake() async {
    await client.wake { [catalog, surfaces] in
      await catalog.wake($0)
      await surfaces.write(from: $0)
    }
    await watch?.desk.write()
    await surfaces.writeHouse()
  }

  /// The widgets of the house show how it was when the app was left. The system gives the app a moment for it.
  func leavesHouse() {
    let time = AwakeTime("widgets")
    Task {
      await surfaces.writeHouse()
      time.end()
    }
  }

  func wentAway() {
    surfaces.rest()
    watch?.desk.rest()
  }

  /// Whether a workspace is there to answer for. Nothing is asked over a closed app or before a pairing.
  var isOpen: Bool { if case .open = client.phase { true } else { false } }

  /// Everything outside the app is looked at again: what was shared, the widgets and what is followed.
  func cameToFront() {
    client.home?.look()
    guard case .open = client.phase else {
      watch?.desk.rest()
      return surfaces.rest()
    }
    surfaces.follow()
    watch?.desk.follow()
    follows.look()
    Task { await shares.look() }
    Task { await surfaces.writeHouse() }
  }

  /// A push without words: notices that were answered elsewhere go.
  func application(
    _ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]
  ) async -> UIBackgroundFetchResult {
    guard let body = try? reader.open(userInfo) else { return .noData }
    await client.tookBack(body)
    await wake()
    return .newData
  }
}
