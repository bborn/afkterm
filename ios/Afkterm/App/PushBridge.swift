import UIKit
import UserNotifications
import WebKit

// Notifications for the page, through Apple's push service. The page posts to
// `afktermPush`:
//   {action: "register"}            ask permission (once) and get the device token
//   {action: "sync", waiting: [id]} agents that still need you; others' notifications
//                                   are cleared and the icon badge shows the count
// and hears back on `afkterm-push` events: {type: "token", token, env},
// {type: "denied"} or {type: "error", message}. The Mac sends the notifications
// (server/apns.ts); a tap on one opens that agent with an `afkterm-open` event.
final class PushBridge: NSObject, UNUserNotificationCenterDelegate {
    static let shared = PushBridge()
    weak var webView: WKWebView?
    // Opens a path from a tapped notification, set by the web view controller.
    var open: (String) -> Void = { _ in }
    private var waitingForToken = false

    // TestFlight and App Store builds get production tokens; builds run from Xcode get sandbox ones.
    #if DEBUG
    private let env = "development"
    #else
    private let env = "production"
    #endif

    func start() {
        UNUserNotificationCenter.current().delegate = self
        // Keep the token fresh when notifications are already allowed.
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            guard settings.authorizationStatus == .authorized else { return }
            DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() }
        }
    }

    func receive(_ body: Any) {
        guard let body = body as? [String: Any], let action = body["action"] as? String else { return }
        switch action {
        case "register": register()
        case "sync": sync(waiting: Set(body["waiting"] as? [String] ?? []))
        default: break
        }
    }

    private func register() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]) { granted, error in
            DispatchQueue.main.async {
                if let error { return self.send(["type": "error", "message": error.localizedDescription]) }
                guard granted else { return self.send(["type": "denied"]) }
                self.waitingForToken = true
                UIApplication.shared.registerForRemoteNotifications()
            }
        }
    }

    func registered(_ token: Data) {
        guard waitingForToken else { return }
        waitingForToken = false
        send(["type": "token", "token": token.map { String(format: "%02x", $0) }.joined(), "env": env])
    }

    func failed(_ error: Error) {
        guard waitingForToken else { return }
        waitingForToken = false
        send(["type": "error", "message": "Couldn't sign up for notifications. \(error.localizedDescription)"])
    }

    private func sync(waiting: Set<String>) {
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { delivered in
            let handled = delivered.filter { note in
                guard let tag = note.request.content.userInfo["tag"] as? String else { return false }
                return !waiting.contains(tag)
            }
            center.removeDeliveredNotifications(withIdentifiers: handled.map(\.request.identifier))
        }
        center.setBadgeCount(waiting.count)
    }

    private func send(_ detail: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: detail),
              let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('afkterm-push',{detail:\(json)}))", completionHandler: nil)
    }

    // MARK: UNUserNotificationCenterDelegate

    // The Mac skips a phone that has afkterm open, so one that arrives anyway is for a reason.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let url = response.notification.request.content.userInfo["url"] as? String
        DispatchQueue.main.async {
            if let url, url.hasPrefix("/") { self.open(url) }
            completionHandler()
        }
    }
}
