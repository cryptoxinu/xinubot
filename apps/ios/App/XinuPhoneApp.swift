import AppIntents
import BackgroundTasks
import SwiftUI
import XinuCards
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
      if scene == .active { Task { await phone.shares.look() } }
      guard scene == .background else { return }
      PhoneDelegate.askForRefresh()
      // Siri knows the bots by the names that they have now, and none after this phone was unpaired.
      BotShortcuts.updateAppShortcutParameters()
    }
    .backgroundTask(.appRefresh(PhoneDelegate.refresh)) { await phone.refreshed() }
    // The system wakes the app when the last file is up, for the message that waits for it.
    .backgroundTask(.urlSession(Self.uploads)) { await phone.client.filesArrived() }
  }

  private var root: some View {
    AppView(client: phone.client, scanner: scanner)
      .modifier(ShareLayer(desk: phone.shares, client: phone.client))
      .environment(\.attachmentSources, .phone)
      .environment(\.talkGear, .phone)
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

/// Lives from the start of the app, also when the system only woke it for a notice and no screen is there.
@MainActor
final class PhoneDelegate: NSObject, UIApplicationDelegate {
  let client: Client
  let shares: ShareDesk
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
    let carrier = UploadCarrier(background: (XinuPhoneApp.uploads, PhoneVault.waiting))
    client = Client(
      platform: Platform(
        keys: keys, mirror: PhoneVault(folder: PhoneVault.standard), notifier: notifier,
        links: PhoneLinks(), session: PhoneSession(), buildEnds: BuildPaper.ends(of: .main)),
      identities: identities, carrier: carrier, transport: AppWays.standard(carrier))
    desk = NoticeDesk(client: client, catalog: catalog)
    shares = ShareDesk(
      client: client, folder: SharedFolder.standard, identities: identities, keys: keys)
    super.init()
    // The system can start the app for an intent alone, and looks for this before any screen is there.
    let intents = IntentDesk(client: client, shares: shares)
    AppDependencyManager.shared.add(dependency: intents)
  }

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    desk.open()
    return true
  }

  func application(
    _ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data
  ) { notifier.registered(.success(token)) }

  func application(
    _ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error
  ) { notifier.registered(.failure(error)) }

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
    await wake()
  }

  private func wake() async {
    await client.wake { [catalog] in await catalog.wake($0) }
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
