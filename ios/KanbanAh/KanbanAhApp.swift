// KanbanAh for iPhone and iPad: hosts the app's screens, holds the OneDrive
// sign-in and lets iOS deliver reminders while the app is closed.
import SwiftUI
import UserNotifications

@main
struct KanbanAhApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    var body: some Scene {
        WindowGroup { WebScreen().ignoresSafeArea() }
    }
}

private struct WebScreen: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> WebViewController { WebViewController() }
    func updateUIViewController(_ controller: WebViewController, context: Context) {}
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    // While the app is open, the page shows the reminder itself.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.sound]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard let card = response.notification.request.content.userInfo["card"] as? String else { return }
        await MainActor.run { Reminders.open(card: card) }
    }
}

/// The reminders iOS should deliver. The page sends the whole list whenever it changes.
@MainActor
enum Reminders {
    static weak var page: WebViewController?
    private static var waiting: String? // tapped before the page was ready

    static func plan(_ items: [[String: Any]]) async throws {
        let center = UNUserNotificationCenter.current()
        if !items.isEmpty { _ = try? await center.requestAuthorization(options: [.alert, .sound]) }
        center.removeAllPendingNotificationRequests()
        for item in items {
            guard let card = item["card"] as? String, let at = item["at"] as? Double else { continue }
            let wait = at / 1000 - Date().timeIntervalSince1970
            guard wait > 0 else { continue }
            let content = UNMutableNotificationContent()
            content.title = item["title"] as? String ?? ""
            content.body = item["text"] as? String ?? ""
            content.sound = .default
            content.userInfo = ["card": card]
            try await center.add(UNNotificationRequest(identifier: card, content: content, trigger: UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false)))
        }
    }

    static func open(card: String) {
        if let page, page.isReady { page.raise("openCard", card) } else { waiting = card }
    }

    static func pageIsReady() {
        guard let card = waiting else { return }
        waiting = nil
        page?.raise("openCard", card)
    }
}
