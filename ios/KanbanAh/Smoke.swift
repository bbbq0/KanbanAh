// Checks run by ios/test.sh in the simulator (debug builds only, with -smoke).
// Launched twice: the second launch finds what the first one saved.
#if DEBUG
import UIKit
import WebKit

/// Answers Microsoft's sign-in address with tokens that work once each.
private final class FakeMicrosoft: URLProtocol {
    static var count = 0, revoked = false

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "login.microsoftonline.com" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        Self.count += 1
        let claims = Data(#"{"preferred_username":"test@example.com"}"#.utf8).base64EncodedString().replacingOccurrences(of: "=", with: "")
        let body = Self.revoked ? #"{"error":"invalid_grant"}"#
            : #"{"access_token":"A\#(Self.count)","refresh_token":"R\#(Self.count)","expires_in":3600,"id_token":"h.\#(claims).s"}"#
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: Self.revoked ? 400 : 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
enum Smoke {
    private static var lines: [String] = []

    static func run(_ page: WebViewController) {
        Task {
            func js(_ code: String) async -> String {
                do {
                    let value = try await page.webView.callAsyncJavaScript(code, arguments: [:], in: nil, contentWorld: .page)
                    return value.map { "\($0)" } ?? "nil"
                }
                catch { return "error: \((error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? error)" }
            }
            func check(_ name: String, _ got: String, _ want: String) { lines.append(got == want ? "ok    \(name)" : "FAIL  \(name): got \(got), wanted \(want)") }

            for _ in 0..<60 where !page.isReady { try? await Task.sleep(for: .milliseconds(500)) }
            check("page loads and reaches the app", "\(page.isReady)", "true")
            URLProtocol.registerClass(FakeMicrosoft.self)
            let load = "const M = await import('app://kanbanah/js/model.js'), s = await import('app://kanbanah/js/store.js'), host = await import('app://kanbanah/js/host.js');"

            if await js("\(load) return M.boards(s.recs).length") == "0" {
                page.auth.signOut()
                check("page knows it is in the iPhone app", await js("\(load) return host.platform"), "ios")
                check("asks to sign in when there is no sign-in", await js("\(load) try { return await host.call('token'); } catch (e) { return e.code; }"), "signin")
                let name = try? await page.auth.request("11111111-2222-3333-4444-555555555555", ["grant_type": "authorization_code", "code": "C1"])
                check("redeems a sign-in", name ?? "nil", "test@example.com")
                check("page gets a token", await js("\(load) return await host.call('token')"), "A1")
                check("a refused token is renewed once for two callers", await js("\(load) return (await Promise.all([1, 2].map(() => host.call('token', { rejected: 'A1' })))).join()"), "A2,A2")
                check("Microsoft's file service answers calls from this app's address",
                      await js("try { return (await fetch('https://graph.microsoft.com/v1.0/me/drive', { headers: { Authorization: 'Bearer x' } })).status; } catch (e) { return String(e); }"), "401")
                check("setup shows the iPhone address", await js("[...document.querySelectorAll('.side-action')].at(-1).click(); await new Promise(r => setTimeout(r, 400)); const ok = document.querySelector('.setup').innerText.includes('kanbanah://auth'); document.querySelector('dialog .icon-btn').click(); return ok"), "1")
                check("saves a board", await js("""
                    \(load) s.commit(M.newBoardChanges(s.recs, 'Holiday')); await new Promise(r => setTimeout(r, 500));
                    const b = M.boards(s.recs)[0], cols = M.columnsOf(s.recs, b.id), c = (id, col, pos, title, priority, tags) => ({ id, kind: 'card', set: { board: b.id, column: cols[col].id, pos, title, desc: '', priority, tags } });
                    s.commit([c('t1', 0, 1, 'Book the ferry', 'high', ['travel']), c('t2', 0, 2, 'Renew passports', 'medium', ['paperwork']), c('t3', 0, 3, 'Ask Sam about the cabin', 'low', [])]);
                    await new Promise(r => setTimeout(r, 800)); return M.boards(s.recs).length + ' ' + document.querySelector('h1').textContent
                    """), "1 Holiday")
                check("opens no other site", await js("location.href = 'https://example.com/'; await new Promise(r => setTimeout(r, 1500)); return location.host"), "kanbanah")
                check("fits the screen", await js("return document.documentElement.scrollWidth <= innerWidth"), "1")
            } else {
                check("board kept after a restart", await js("return document.querySelector('h1').textContent"), "Holiday")
                FakeMicrosoft.count = 2
                check("still signed in after a restart", await js("\(load) return await host.call('token')"), "A3")
                FakeMicrosoft.revoked = true
                check("a revoked sign-in asks again", await js("\(load) try { return await host.call('token', { rejected: 'A3' }); } catch (e) { return e.code; }"), "signin")
            }
            lines.append(lines.contains { $0.hasPrefix("FAIL") } ? "FAILED" : "PASSED")
            let file = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("smoke.txt")
            try? lines.joined(separator: "\n").write(to: file, atomically: true, encoding: .utf8)
        }
    }
}
#endif
