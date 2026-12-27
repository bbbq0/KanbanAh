// Microsoft sign-in for iPhone: authorization code + PKCE in the system's sign-in
// sheet. Like on Windows, the sign-in lasts 90 days and every use issues a fresh one.
// It is kept in the Keychain on this device only.
import AuthenticationServices
import CryptoKit
import Security
import UIKit

struct SignInNeeded: LocalizedError {
    var errorDescription: String? { "Please sign in to OneDrive again." }
}

@MainActor
final class OneDriveAuth: NSObject {
    private struct Saved: Codable { var clientId: String; var refresh: String }

    private static let authority = "https://login.microsoftonline.com/consumers/oauth2/v2.0"
    private static let scope = "openid profile offline_access Files.ReadWrite.AppFolder Tasks.ReadWrite"
    private static let redirect = "kanbanah://auth"

    var window: () -> UIWindow? = { nil }
    private var saved: Saved? = OneDriveAuth.load()
    private var access: String?
    private var expires = Date.distantPast
    private var renewing: Task<String, Error>?
    private var session: ASWebAuthenticationSession?

    /// A valid access token, renewed when needed. rejected: one OneDrive just refused.
    func token(rejected: String?) async throws -> String {
        if let renewing { return try await renewing.value } // a refresh token works once
        guard let saved else { throw SignInNeeded() }
        if let access, access != rejected, Date() < expires { return access }
        let task = Task { () throws -> String in
            defer { renewing = nil }
            _ = try await request(saved.clientId, ["grant_type": "refresh_token", "refresh_token": saved.refresh])
            return access ?? ""
        }
        renewing = task
        return try await task.value
    }

    func signOut() {
        session?.cancel()
        saved = nil
        access = nil
        SecItemDelete(Self.item as CFDictionary)
    }

    /// Returns the account name.
    func signIn(clientId: String) async throws -> String {
        guard UUID(uuidString: clientId) != nil else { throw Problem("That is not a valid client ID.") }
        session?.cancel()
        let verifier = Self.random(), state = Self.random()
        let challenge = Self.base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
        var url = URLComponents(string: Self.authority + "/authorize")!
        url.queryItems = ["client_id": clientId, "response_type": "code", "redirect_uri": Self.redirect, "scope": Self.scope, "state": state,
                          "code_challenge": challenge, "code_challenge_method": "S256", "prompt": "select_account"].map { URLQueryItem(name: $0, value: $1) }

        let answer: URL = try await withCheckedThrowingContinuation { done in
            let session = ASWebAuthenticationSession(url: url.url!, callbackURLScheme: "kanbanah") { url, error in
                if let url { done.resume(returning: url) }
                else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { done.resume(throwing: Problem("Sign-in was cancelled.")) }
                else { done.resume(throwing: error ?? Problem("Sign-in was not finished.")) }
            }
            session.presentationContextProvider = self
            self.session = session
            session.start() // a failure to start also reaches the handler above
        }
        let items = URLComponents(url: answer, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func get(_ name: String) -> String? { items.first { $0.name == name }?.value }
        guard get("state") == state else { throw Problem("Sign-in was interrupted. Please try again.") }
        guard let code = get("code") else {
            throw Problem(get("error") == "access_denied" ? "Sign-in was cancelled." : get("error_description") ?? get("error") ?? "Sign-in was not finished.")
        }
        return try await request(clientId, ["grant_type": "authorization_code", "code": code, "redirect_uri": Self.redirect, "code_verifier": verifier])
    }

    /// Redeems a code or refresh token and stores the renewed sign-in. Returns the account name.
    func request(_ clientId: String, _ fields: [String: String]) async throws -> String {
        var form = fields
        form["client_id"] = clientId
        form["scope"] = Self.scope
        var req = URLRequest(url: URL(string: Self.authority + "/token")!, timeoutInterval: 30)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        let plain = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        req.httpBody = Data(form.map { "\($0)=\($1.addingPercentEncoding(withAllowedCharacters: plain)!)" }.joined(separator: "&").utf8)
        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        guard status == 200, let token = body["access_token"] as? String else {
            if form["grant_type"] == "refresh_token", ["invalid_grant", "interaction_required"].contains(body["error"] as? String ?? "") {
                signOut()
                throw SignInNeeded()
            }
            // Anything else, such as an outage, must not lose the sign-in.
            let text = body["error_description"] as? String ?? "Microsoft sign-in failed (\(status))."
            throw Problem(String(text.prefix { !$0.isNewline }))
        }
        access = token
        expires = Date().addingTimeInterval((body["expires_in"] as? Double ?? 0) - 120)
        try save(Saved(clientId: clientId, refresh: body["refresh_token"] as? String ?? form["refresh_token"] ?? ""))
        return Self.accountName(body["id_token"] as? String)
    }

    private static func accountName(_ idToken: String?) -> String {
        let parts = idToken?.split(separator: ".") ?? []
        guard parts.count > 1 else { return "Microsoft account" }
        var text = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        text += String(repeating: "=", count: (4 - text.count % 4) % 4)
        let claims = Data(base64Encoded: text).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
        return claims?["preferred_username"] as? String ?? claims?["name"] as? String ?? "Microsoft account"
    }

    // MARK: Keychain

    private static let item: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "KanbanAh.OneDrive", kSecAttrAccount as String: "signin"]

    private static func load() -> Saved? {
        var found: CFTypeRef?
        guard SecItemCopyMatching(item.merging([kSecReturnData as String: true]) { $1 } as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return try? JSONDecoder().decode(Saved.self, from: data)
    }

    private func save(_ new: Saved) throws {
        saved = new
        let value: [String: Any] = [kSecValueData as String: try JSONEncoder().encode(new), kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(Self.item as CFDictionary, value as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(Self.item.merging(value) { $1 } as CFDictionary, nil) }
        if status != errSecSuccess { throw Problem("The sign-in could not be stored on this device (\(status)).") }
    }

    private static func random() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { fatalError("No secure random numbers") }
        return base64url(Data(bytes))
    }

    private static func base64url(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

extension OneDriveAuth: ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { window() ?? ASPresentationAnchor() }
}
