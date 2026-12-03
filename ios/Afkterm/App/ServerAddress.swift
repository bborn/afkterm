import Foundation

// The Mac's afkterm address, kept in UserDefaults under the key the Settings
// bundle edits, so it can be changed in Settings → afkterm.
enum ServerAddress {
    static let key = "serverURL"

    static var current: URL? {
        parse(UserDefaults.standard.string(forKey: key) ?? "").map(origin)
    }

    // Saves the address's origin. A pairing link (https://mac/#pair=123456) is
    // returned whole so the first load can pair, but only the origin is kept.
    static func save(_ text: String) -> URL? {
        guard let url = parse(text) else { return nil }
        UserDefaults.standard.set(origin(url).absoluteString, forKey: key)
        return url
    }

    static func parse(_ text: String) -> URL? {
        var value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.isEmpty { return nil }
        if !value.contains("://") { value = "https://" + value }
        guard let url = URL(string: value),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = url.host, !host.isEmpty else { return nil }
        return url
    }

    static func origin(_ url: URL) -> URL {
        var parts = URLComponents()
        parts.scheme = url.scheme?.lowercased()
        parts.host = url.host
        parts.port = url.port
        parts.path = "/"
        return parts.url ?? url
    }

    static func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        a.scheme?.lowercased() == b.scheme?.lowercased() && a.host?.lowercased() == b.host?.lowercased() && port(a) == port(b)
    }

    private static func port(_ url: URL) -> Int? {
        url.port ?? (url.scheme?.lowercased() == "https" ? 443 : 80)
    }
}
