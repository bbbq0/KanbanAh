"""End-to-end test of the Windows app against a fake Microsoft sign-in server.

  powershell -File desktop\\build.ps1 -Test -Out <folder>
  python desktop\\test.py <folder>

Drives the real program through WebView2's debugging port. Test builds tick every
5 seconds instead of 20, so hidden syncs come every 15 seconds instead of 60.
"""
import base64, ctypes, http.server, json, os, shutil, socket, struct, subprocess, sys, tempfile, threading, time, urllib.parse, urllib.request
from ctypes import wintypes

OUT = os.path.abspath(sys.argv[1])
EXE = os.path.join(OUT, "KanbanAhTest.exe")
DATA = tempfile.mkdtemp(prefix="kanban-test-")
user32 = ctypes.WinDLL("user32")
failures = 0


def check(name, ok, detail=""):
    global failures
    failures += not ok
    print(("ok    " if ok else "FAIL  ") + name + (f"   {detail}" if detail or not ok else ""), flush=True)


class Fake(http.server.BaseHTTPRequestHandler):
    """Issues sign-ins that work once each, like Microsoft's rotation, and expire at once."""
    mode, current, count, reused, forms = "ok", None, 0, 0, []

    def log_message(self, *a): pass

    def do_POST(self):
        form = dict(urllib.parse.parse_qsl(self.rfile.read(int(self.headers["Content-Length"])).decode()))
        F = Fake
        F.forms.append(form)
        status, body = 200, None
        if F.mode == "down":
            status, body = 503, "unavailable"
        elif F.mode == "revoked":
            status, body = 400, json.dumps({"error": "invalid_grant", "error_description": "revoked"})
        else:
            if form["grant_type"] == "refresh_token" and form["refresh_token"] != F.current:
                F.reused += 1
            F.count += 1
            F.current = f"R{F.count}"
            claims = base64.urlsafe_b64encode(json.dumps({"preferred_username": "test@example.com"}).encode()).decode().rstrip("=")
            body = json.dumps({"access_token": f"A{F.count}", "refresh_token": F.current, "expires_in": 121, "id_token": f"h.{claims}.s"})
        self.send_response(status)
        self.end_headers()
        self.wfile.write(body.encode())


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fake)
threading.Thread(target=server.serve_forever, daemon=True).start()
with socket.socket() as s:
    s.bind(("127.0.0.1", 0))
    DEBUG = s.getsockname()[1]
ENV = dict(os.environ, KANBAN_TEST_ID=f"KanbanAhTest{os.getpid()}", KANBAN_TEST_DATA=DATA, KANBAN_TEST_AUTHORITY=f"http://127.0.0.1:{server.server_port}",
           WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f"--remote-debugging-port={DEBUG}")


class Page:
    def __init__(self):
        for _ in range(80):
            try:
                tabs = json.load(urllib.request.urlopen(f"http://127.0.0.1:{DEBUG}/json", timeout=2))
                url = next(t["webSocketDebuggerUrl"] for t in tabs if t["url"].startswith("https://kanban-sync.example"))
                break
            except (OSError, StopIteration):
                time.sleep(.25)
        host, path = url[5:].split("/", 1)
        self.sock = socket.create_connection(("127.0.0.1", DEBUG), 20)
        self.sock.sendall(f"GET /{path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {base64.b64encode(os.urandom(16)).decode()}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode())
        self.f = self.sock.makefile("rb")
        while self.f.readline() != b"\r\n": pass
        self.n = 0
        for _ in range(40):
            if self.js("return !!document.querySelector('main')"): break
            time.sleep(.25)

    def call(self, method, **params):
        self.n += 1
        d, m = json.dumps({"id": self.n, "method": method, "params": params}).encode(), os.urandom(4)
        size = bytes([0x80 | len(d)]) if len(d) < 126 else b"\xfe" + struct.pack(">H", len(d))
        self.sock.sendall(b"\x81" + size + m + bytes(b ^ m[i % 4] for i, b in enumerate(d)))
        while True:
            buf, last = b"", False
            while not last:
                a, b = self.f.read(2)
                n = b & 127
                if n == 126: n = struct.unpack(">H", self.f.read(2))[0]
                elif n == 127: n = struct.unpack(">Q", self.f.read(8))[0]
                buf, last = buf + self.f.read(n), a & 0x80
            r = json.loads(buf)
            if r.get("id") == self.n: return r["result"]

    def js(self, code):
        r = self.call("Runtime.evaluate", expression=f"(async()=>{{{code}}})()", awaitPromise=True, returnByValue=True)
        if "exceptionDetails" in r: raise RuntimeError(r["exceptionDetails"])
        return r["result"].get("value")


def gone():
    """Wait for the old display component to close, so the next connection is to the new one."""
    for _ in range(80):
        try: socket.create_connection(("127.0.0.1", DEBUG), .5).close()
        except OSError: return
        time.sleep(.25)


def windows(pid, cls=None):
    found = []
    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def each(h, _):
        p = wintypes.DWORD()
        user32.GetWindowThreadProcessId(h, ctypes.byref(p))
        title, name = ctypes.create_unicode_buffer(99), ctypes.create_unicode_buffer(99)
        user32.GetWindowTextW(h, title, 99)
        user32.GetClassNameW(h, name, 99)
        if p.value == pid and title.value == "KanbanAh" and (name.value == cls if cls else name.value != "#32770"): found.append(h)
        return True
    user32.EnumWindows(each, 0)
    return found


def visible(pid): return any(user32.IsWindowVisible(h) for h in windows(pid))
def start(*args): return subprocess.Popen([EXE, *args], env=ENV)


# Stands in for OneDrive's file service inside the page.
STUB = """
  window.cloud = window.cloud ?? { text: null, v: 0, gets: 0, tokens: [], refuse: null };
  window.fetch = async (u, q = {}) => {
    const c = window.cloud, J = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (String(u) === 'https://dl.example/x') return new Response(c.text);
    const t = q.headers.Authorization; c.tokens.push(t);
    if (c.refuse === 'next') { c.refuse = null; return J({}, 401); }
    if (String(u).includes('/todo/')) {
      c.todo = c.todo ?? { sent: [] };
      if (q.method === 'PATCH') { c.todo.sent.push([String(u).split('/').at(-1), JSON.parse(q.body).status]); return J({}); }
      if (String(u).endsWith('/lists')) return J({ value: [{ id: 'L1', displayName: 'Tasks' }] });
      if (String(u).endsWith('/checklistItems')) return J({ value: [{ displayName: 'Bag', isChecked: false }] });
      return J({ value: ['Buy milk', 'Call Ann'].map((title, i) => ({ id: 'T' + i, title, status: 'notStarted', importance: 'high', createdDateTime: '2024-03-10T12:00:00Z', body: { contentType: 'text', content: '' }, categories: [] })) });
    }
    if (q.method === 'PUT') { c.text = q.body; return J({ eTag: 'e' + ++c.v }); }
    c.gets++;
    return c.text === null ? J({}, 404) : J({ eTag: 'e' + c.v, '@microsoft.graph.downloadUrl': 'https://dl.example/x' });
  };"""
STATUS = "return document.querySelector('.sync').innerText.trim()"

app = start("--hidden")
try:
    page = Page()
    check("starts hidden, still running", app.poll() is None and not visible(app.pid))
    check("page knows it is in the Windows app", page.js("return (await import('./js/host.js')).isNative"))
    start().wait(10)
    for _ in range(30):
        if visible(app.pid): break
        time.sleep(.1)
    time.sleep(.5)
    check("starting it again opens the first window", visible(app.pid) and app.poll() is None)

    size = page.js("return [innerWidth, innerHeight, devicePixelRatio, screen.availWidth]")
    check("window opens at a sensible size for the display scaling", size[0] > min(1200, size[3] * .85), size)
    check("Microsoft's file service answers calls from this app's address", page.js("try { return (await fetch('https://graph.microsoft.com/v1.0/me/drive', { headers: { Authorization: 'Bearer x' } })).status; } catch (e) { return String(e); }") == 401)
    page.js(STUB + """
      const M = await import('./js/model.js'), s = await import('./js/store.js');
      s.commit(M.newBoardChanges(s.recs, 'Desk')); await new Promise(r => setTimeout(r, 200));
      [...document.querySelectorAll('.side-action')].at(-1).click(); await new Promise(r => setTimeout(r, 200));
      window.press = t => [...document.querySelectorAll('dialog button, dialog a.button')].find(b => b.textContent === t).click();
      window.setup = () => document.querySelector('.setup')?.innerText ?? '';""")
    url_file = os.path.join(DATA, "browser-url.txt")
    def shot(n):
        if len(sys.argv) > 2: open(sys.argv[2].replace(".png", f"-{n}.png"), "wb").write(base64.b64decode(page.call("Page.captureScreenshot", format="png")["data"]))
    shot("step1")
    check("setup starts at registration, with the right values", all(x in page.js("return setup()") for x in ("Step 1 of 3", "http://localhost", "mobile & desktop", "Personal Microsoft accounts only")))
    page.js("press(\"Open Microsoft's page\")")
    time.sleep(.6)
    check("opens Microsoft's page in the browser", os.path.exists(url_file) and open(url_file).read().startswith("https://entra.microsoft.com/#view/"))
    if os.path.exists(url_file): os.remove(url_file)
    page.js("window.open('https://example.com/'); const a = document.createElement('a'); a.href = 'https://example.com/'; a.click()")
    time.sleep(.4)
    check("opens no other site", not os.path.exists(url_file) and page.js("return location.host") == "kanban-sync.example")
    page.js("press('Next'); document.querySelector('.setup input').value = 'my app'; press('Next')")
    check("explains a wrong client ID", "does not look like a client ID" in page.js("return setup()"))
    shot("step2")
    page.js("document.querySelector('.setup input').value = ' 11111111-2222-3333-4444-555555555555 '; press('Next'); press('Connect OneDrive')")
    time.sleep(.6)
    check("waits for the browser, with help at hand", "Finish in your browser" in page.js("return setup()"))
    shot("step3")
    first = open(url_file).read()
    os.remove(url_file)
    page.js("press('Start again')")
    time.sleep(.6)
    check("Start again replaces the first attempt quietly", os.path.exists(url_file) and open(url_file).read() != first and "Finish in your browser" in page.js("return setup()"))
    old = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(open(url_file).read()).query))
    urllib.request.urlopen(f"{old['redirect_uri']}/?error=access_denied&state={old['state']}").read()
    time.sleep(.5)
    check("shows why a sign-in failed", "Sign-in was cancelled" in page.js("return setup()"))
    os.remove(url_file)
    page.js("press('Connect OneDrive')")
    for _ in range(40):
        if os.path.exists(url_file): break
        time.sleep(.1)
    q = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(open(url_file).read()).query))
    port = urllib.parse.urlparse(q["redirect_uri"]).port
    idle = socket.create_connection(("127.0.0.1", port))  # browsers open spare connections
    def get(path):
        try: return urllib.request.urlopen(f"http://localhost:{port}{path}", timeout=5).status
        except urllib.error.HTTPError as e: return e.code
    check("ignores stray and forged answers", [get("/favicon.ico"), get("/?code=evil&state=wrong")] == [404, 404])
    check("accepts the real answer", get(f"/?code=C1&state={q['state']}") == 200)
    time.sleep(1.5)
    import hashlib
    proof = base64.urlsafe_b64encode(hashlib.sha256(Fake.forms[0]["code_verifier"].encode()).digest()).decode().rstrip("=")
    check("sign-in proof (PKCE) matches", proof == q["code_challenge"] and Fake.forms[0]["redirect_uri"] == q["redirect_uri"])
    check("connected and uploaded", page.js(STATUS) == "Synced" and page.js("return cloud.text.includes('Desk')"), page.js("return document.querySelector('dialog')?.innerText.split('\\n')[2]"))
    idle.close()
    if len(sys.argv) > 2:
        page.js("document.querySelector('dialog .icon-btn').click()")
        open(sys.argv[2], "wb").write(base64.b64decode(page.call("Page.captureScreenshot", format="png")["data"]))
    raw = open(os.path.join(DATA, "signin.bin"), "rb").read()
    check("sign-in is encrypted on disk", b"efresh" not in raw and Fake.current.encode() not in raw)

    BOARDS = os.path.join(DATA, "Documents", "kanban-data.json")
    check("asks Microsoft for its own folder and To Do", "Files.ReadWrite.AppFolder Tasks.ReadWrite" in q["scope"], q["scope"])
    page.js("document.querySelector('dialog .icon-btn')?.click(); [...document.querySelectorAll('.side-action')][0].click(); await new Promise(r => setTimeout(r, 500))")
    shot("todo")
    picked = page.js("const d = document.querySelector('dialog'), n = d.querySelectorAll('.todo-list label').length; d.querySelector('.todo-list input').click(); press('Add to board'); await new Promise(r => setTimeout(r, 500)); return [n, !!document.querySelector('dialog'), document.querySelector('.card h3')?.textContent]")
    check("picks a To Do task onto the board", picked == [2, False, "Buy milk"], picked)
    card = page.js("document.querySelector('.card').click(); await new Promise(r => setTimeout(r, 200)); const d = document.querySelector('dialog'), t = d.innerText, note = d.querySelectorAll('textarea')[1].value; d.querySelector('.icon-btn').click(); return [note, t.includes('Created Mar 10, 2024'), t.includes('Microsoft To Do')]")
    check("the card keeps its steps and creation date", card == ["[ ] Bag", True, True], card)
    again = page.js("[...document.querySelectorAll('.side-action')][0].click(); await new Promise(r => setTimeout(r, 500)); const d = document.querySelector('dialog'), i = d.querySelector('.todo-list input'), t = d.querySelector('.todo-list').innerText; d.querySelector('.icon-btn').click(); return [i.disabled, t.includes('Already on Desk')]")
    check("a task already on a board can't be added twice", again == [True, True], again)
    page.js("const M = await import('./js/model.js'), s = await import('./js/store.js'), c = Object.values(s.recs).find(r => r.v.todo), col = M.columnsOf(s.recs, c.v.board).at(-1); s.commit(M.moveCardChanges(s.recs, c.id, col.id))")
    for _ in range(20):
        if page.js("return cloud.todo.sent.length"): break
        time.sleep(.5)
    time.sleep(1.5)
    check("moving the card to Completed completes the To Do task", page.js("return cloud.todo.sent") == [["T0", "completed"]], page.js("return cloud.todo.sent"))
    check("boards are saved in the Documents folder", os.path.exists(BOARDS) and "Buy milk" in open(BOARDS, encoding="utf-8").read())
    page.js("const s = await import('./js/store.js'), c = Object.values(s.recs).find(r => r.v.todo); s.commit([{ id: c.id, kind: 'card', set: { deleted: true } }])")

    for h in windows(app.pid): user32.PostMessageW(h, 0x112, 0xF060, 0)  # what the X button sends
    time.sleep(.5)
    check("close button hides, app keeps running", app.poll() is None and not visible(app.pid))

    page.js("""const M = await import('./js/model.js'), o = M.parseDoc(cloud.text), b = Object.values(o).find(r => r.kind === 'board');
      M.applyChanges(o, [{ id: b.id, kind: 'board', set: { name: 'Renamed on phone' } }]); cloud.text = M.serialize(o); cloud.v++; cloud.gets = 0;
      const s = await import('./js/store.js'), col = M.columnsOf(s.recs, b.id)[0], at = new Date(Date.now() - 60000), p = n => String(n).padStart(2, '0');
      window.notes = 0; const post = chrome.webview.postMessage.bind(chrome.webview);
      try { chrome.webview.postMessage = m => { if (m.method === 'notify') window.notes++; post(m); }; } catch {}
      s.recs.due1 = { id: 'due1', kind: 'card', v: { board: b.id, column: col.id, pos: 1, title: 'Call', priority: 'low', tags: [], due: M.localDate(at), dueTime: p(at.getHours()) + ':' + p(at.getMinutes()), reminder: 0 }, t: {} };
      for (const f of Object.keys(s.recs.due1.v)) s.recs.due1.t[f] = 1;""")
    began = time.time()
    while time.time() - began < 75 and page.js("return cloud.gets") == 0: time.sleep(1)
    time.sleep(1)
    check("syncs by itself while hidden", page.js("return (await import('./js/store.js')).recs && document.querySelector('h1').textContent") == "Renamed on phone", f"after {time.time() - began:.0f}s")
    FIRED = "return Object.keys(JSON.parse(localStorage.getItem('ks.fired') ?? '{}')).length"
    for _ in range(12):
        if page.js(FIRED): break
        time.sleep(1)
    check("reminder fires while hidden", page.js(FIRED) == 1)

    page.js("cloud.gets = 0")
    time.sleep(33)
    idle_syncs = page.js("return cloud.gets")
    check("keeps syncing with nobody touching it", idle_syncs in (2, 3), f"{idle_syncs} syncs in 33s, one per 15s expected")

    SYNC = "const od = await import('./js/onedrive.js'), s = await import('./js/store.js'); try { await od.sync(s); return 'ok'; } catch (e) { return e.constructor.name + ': ' + e.message; }"
    for _ in range(8):
        time.sleep(1.05)
        page.js(SYNC)
    check("every renewal uses the newest sign-in", Fake.reused == 0 and Fake.count >= 9, f"{Fake.count} renewals")
    page.js("cloud.refuse = 'next'")
    page.js(SYNC)
    check("recovers when OneDrive refuses a token", page.js(SYNC) == "ok")

    Fake.mode = "down"
    time.sleep(1.1)
    down = page.js(SYNC)
    Fake.mode = "ok"
    check("an outage does not lose the sign-in", down.startswith("Error") and page.js(SYNC) == "ok", down)

    page.js("window.answer = null; setTimeout(() => { window.answer = confirm('Sure?'); }, 0)")
    boxes = []
    for _ in range(50):
        boxes = windows(app.pid, "#32770")
        if boxes: break
        time.sleep(.1)
    time.sleep(.3)
    for h in boxes: user32.PostMessageW(h, 0x111, 1, 0)
    time.sleep(.7)
    check("confirmation boxes work", page.js("return window.answer") is True)
    check("Start with Windows switches on and off", page.js("const { call } = await import('./js/host.js'); return [await call('setAutoStart', { on: true }), await call('setAutoStart', { on: false })]") == [True, False])

    app.kill()
    app.wait()
    gone()
    app = start("--hidden")
    page = Page()
    page.js(STUB)
    check("after a crash and restart: boards kept, still signed in", page.js("return document.querySelector('h1').textContent") == "Renamed on phone" and page.js(SYNC) == "ok")
    check("still the newest sign-in after restart", Fake.reused == 0)
    Fake.mode = "revoked"
    time.sleep(1.1)
    check("a revoked sign-in asks again", page.js(SYNC).startswith("SignInNeeded"), page.js("return 'boards still here: ' + !!document.querySelector('.board')"))
    subprocess.run([EXE, "--quit"], env=ENV, timeout=20)
    check("--quit closes the running app", app.poll() is not None or app.wait(3) is not None)

    gone()
    OLD, NEW = DATA, tempfile.mkdtemp(prefix="kanban-test-")
    os.remove(os.path.join(OLD, "signin.bin")) if os.path.exists(os.path.join(OLD, "signin.bin")) else None
    ENV.update(KANBAN_TEST_DATA=NEW, KANBAN_TEST_OLD=OLD)
    app = start("--hidden")
    page = Page()
    check("boards made under the old name are brought over", page.js("return document.querySelector('h1').textContent") == "Renamed on phone" and os.path.isdir(os.path.join(OLD, "WebView")))
    subprocess.run([EXE, "--quit"], env=ENV, timeout=20)
    app.wait(5)
    gone()
    FRESH = tempfile.mkdtemp(prefix="kanban-test-")
    shutil.copytree(os.path.join(OLD, "Documents"), os.path.join(FRESH, "Documents"))
    ENV.update(KANBAN_TEST_DATA=FRESH, KANBAN_TEST_OLD="")
    app = start("--hidden")
    page = Page()
    check("a reinstalled app gets its boards back from Documents", page.js("return document.querySelector('h1').textContent") == "Renamed on phone")
    shutil.rmtree(NEW, ignore_errors=True)

    # The fake server has no encryption, so also reach Microsoft's real one. It must answer, and refuse this made-up code.
    subprocess.run([EXE, "--quit"], env=ENV, timeout=20)
    app.wait(5)
    gone()
    ENV.update(KANBAN_TEST_AUTHORITY="https://login.microsoftonline.com/consumers/oauth2/v2.0")
    app = start("--hidden")
    page = Page()
    page.js("window.answer = ''; (await import('./js/host.js')).call('signIn', { clientId: '11111111-2222-3333-4444-555555555555' }).catch(e => { window.answer = e.message; })")
    url_file = os.path.join(FRESH, "browser-url.txt")
    for _ in range(40):
        if os.path.exists(url_file): break
        time.sleep(.1)
    q = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(open(url_file).read()).query))
    urllib.request.urlopen(f"{q['redirect_uri']}/?code=made-up&state={q['state']}").read()
    for _ in range(40):
        if page.js("return window.answer"): break
        time.sleep(.5)
    check("reaches Microsoft's real sign-in server", page.js("return window.answer").startswith("AADSTS"), page.js("return window.answer")[:120])
    log = os.path.join(DATA, "log.txt")
    print("log:", open(log).read()[:600] if os.path.exists(log) else "empty")
finally:
    app.kill()
    server.shutdown()
    time.sleep(1.5)
    shutil.rmtree(DATA, ignore_errors=True)
    shutil.rmtree(ENV["KANBAN_TEST_DATA"], ignore_errors=True)
print("\n" + (f"{failures} FAILED" if failures else "ALL PASSED"))
sys.exit(bool(failures))
