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
        # Right after a start the first connection can be to a page that is still being replaced.
        for attempt in range(4):
            try: return self.connect()
            except (TimeoutError, OSError, struct.error) as e: print(f"note  reconnecting to the app ({e!r})", flush=True)
        raise RuntimeError("the app does not answer")

    def connect(self):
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
        self.sock.settimeout(6)
        for _ in range(40):
            if self.js("return !!document.querySelector('main')"): break
            time.sleep(.25)
        self.sock.settimeout(20)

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
      c.todo = c.todo ?? { sent: [], tasks: ['Buy milk', 'Call Ann'].map((title, i) => ({ id: 'T' + i, title, status: 'notStarted', importance: 'high', createdDateTime: '2024-03-10T12:00:00Z', body: { contentType: 'text', content: '' }, categories: [] })) };
      const one = c.todo.tasks.find(t => String(u).endsWith('/' + t.id));
      if (one && q.method === 'PATCH') { const b = JSON.parse(q.body); if (b.status) c.todo.sent.push([one.id, b.status]); Object.assign(one, b); }
      if (one) return J(one);
      if (String(u).endsWith('/lists')) return J({ value: [{ id: 'L1', displayName: 'Tasks' }] });
      if (String(u).endsWith('/checklistItems')) return J({ value: [{ displayName: 'Bag', isChecked: false }] });
      return J({ value: c.todo.tasks.filter(t => t.status !== 'completed') });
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
    for _ in range(40):
        if Fake.forms and page.js(STATUS) == "Synced": break
        time.sleep(.5)
    import hashlib
    proof = base64.urlsafe_b64encode(hashlib.sha256(Fake.forms[0]["code_verifier"].encode()).digest()).decode().rstrip("=")
    check("sign-in proof (PKCE) matches", proof == q["code_challenge"] and Fake.forms[0]["redirect_uri"] == q["redirect_uri"])
    check("connected and uploaded", page.js(STATUS) == "Synced" and page.js("return cloud.text.includes('Desk')"), page.js("return document.querySelector('dialog')?.innerText.split('\\n')[2]"))
    idle.close()
    moved = page.js("""const at = () => { const b = document.querySelector('.sync'), r = b.getBoundingClientRect(); return [b.innerText.trim(), Math.round(r.left), Math.round(r.width), Math.round(document.querySelector('.search').getBoundingClientRect().left)]; };
        const seen = [at()], o = new MutationObserver(() => seen.push(at())); o.observe(document.body, { childList: true, subtree: true });
        dispatchEvent(new Event('offline')); await new Promise(r => setTimeout(r, 100));
        document.querySelector('.sync').click();
        for (let i = 0; i < 50 && at()[0] !== 'Synced'; i++) await new Promise(r => setTimeout(r, 100));
        o.disconnect(); return seen""")
    check("the sync status keeps its width, so nothing beside it moves", {"Synced", "Syncing\u2026", "Offline"} <= {m[0] for m in moved} and len({tuple(m[1:]) for m in moved}) == 1 and moved[0][2] == 140 and moved[-1][0] == "Synced", moved)
    tight = page.js("const b = document.querySelector('.sync'), s = b.querySelector('span'), old = s.textContent; const bad = ['Not syncing', 'Syncing\u2026', 'Sign in again', 'Offline', 'Sync failed', 'Waiting to sync', 'Synced'].filter(t => { s.textContent = t; return b.scrollWidth > b.clientWidth || s.getBoundingClientRect().right > b.getBoundingClientRect().right - 4; }); s.textContent = old; return bad")
    check("every sync status fits", tight == [], tight)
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
    again = page.js("[...document.querySelectorAll('.side-action')][0].click(); await new Promise(r => setTimeout(r, 500)); const d = document.querySelector('dialog'), f = d.querySelector('[aria-label=Show]'), text = () => d.querySelector('.todo-list').innerText, a = text().includes('Buy milk'), n = d.innerText.includes('1 already added is hidden'); f.value = 'added'; f.dispatchEvent(new Event('change')); const i = d.querySelector('.todo-list input'), t = text(); return [a, n, i.disabled, t.includes('Already on Desk'), t.includes('Call Ann')]")
    shot("todo-added")
    page.js("const d = document.querySelector('dialog'), f = d.querySelector('[aria-label=Show]'); f.value = 'new'; f.dispatchEvent(new Event('change')); d.querySelector('.icon-btn').click()")
    check("added tasks are hidden, and can't be added twice", again == [False, True, True, True, False], again)
    for _ in range(20):
        if page.js("return cloud.todo.tasks[0].body.content"): break
        time.sleep(.5)
    check("the task's notes in To Do say it was added", page.js("return cloud.todo.tasks[0].body.content") == "Added to KanbanAh")
    page.js("const M = await import('./js/model.js'), s = await import('./js/store.js'), c = Object.values(s.recs).find(r => r.v.todo), col = M.columnsOf(s.recs, c.v.board).at(-1); s.commit(M.moveCardChanges(s.recs, c.id, col.id))")
    for _ in range(20):
        if page.js("return cloud.todo.sent.length"): break
        time.sleep(.5)
    time.sleep(1.5)
    check("moving the card to Completed completes the To Do task", page.js("return cloud.todo.sent") == [["T0", "completed"]], page.js("return cloud.todo.sent"))
    page.js("cloud.todo.tasks[0].status = 'notStarted'")
    DONE = "const M = await import('./js/model.js'), s = await import('./js/store.js'), c = Object.values(s.recs).find(r => r.v.todo); return M.isFinished(s.recs, c)"
    def soon(want):
        for _ in range(8):
            page.js("document.querySelector('.sync').click()")
            time.sleep(.8)
            if page.js(DONE) == want: return True
    reopened = soon(False)
    page.js("cloud.todo.tasks[0].status = 'completed'")
    check("reopening and completing the task in To Do moves the card", reopened and soon(True) and len(page.js("return cloud.todo.sent")) == 1, page.js("return cloud.todo.sent"))
    check("boards are saved in the Documents folder", os.path.exists(BOARDS) and "Buy milk" in open(BOARDS, encoding="utf-8").read())
    page.js("const s = await import('./js/store.js'), c = Object.values(s.recs).find(r => r.v.todo); s.commit([{ id: c.id, kind: 'card', set: { deleted: true } }])")

    # Real clicks and typing, as a person adds cards.
    def click(sel):
        x, y = page.js(f"const r = document.querySelector('{sel}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]")
        for kind in ("mousePressed", "mouseReleased"): page.call("Input.dispatchMouseEvent", type=kind, x=x, y=y, button="left", clickCount=1)
        time.sleep(.3)
    TITLES = "return [...document.querySelectorAll('.column .card h3')].map(x => x.textContent)"
    click(".column .add-card")
    page.call("Input.insertText", text="Typed one")
    click(".quick button[type=submit]")
    page.call("Input.insertText", text="Typed two")
    for kind in ("keyDown", "keyUp"): page.call("Input.dispatchKeyEvent", type=kind, key="Enter", code="Enter", windowsVirtualKeyCode=13, text="\r" if kind == "keyDown" else "")
    time.sleep(.3)
    typed = page.js(TITLES)
    check("Add card adds cards, by button and by Enter", typed == ["Typed one", "Typed two"], typed)
    page.call("Input.insertText", text="Typed three")
    click(".quick .row button:nth-child(2)")
    page.js("press('Add card'); await new Promise(r => setTimeout(r, 200))")
    typed = page.js(TITLES)
    check("More details adds the card too", typed == ["Typed one", "Typed two", "Typed three"], typed)
    page.js("setTimeout(() => { throw new Error('test fault'); }); await new Promise(r => setTimeout(r, 200))")
    check("a fault shows a message", "test fault" in page.js("return document.body.innerText"))
    page.js("const s = await import('./js/store.js'); s.commit(Object.values(s.recs).filter(r => /^Typed/.test(r.v.title)).map(r => ({ id: r.id, kind: 'card', set: { deleted: true } }))); document.querySelectorAll('.toast button').forEach(b => b.click())")

    page.js("""const M = await import('./js/model.js'), s = await import('./js/store.js'), b = M.boards(s.recs)[0], c = M.columnsOf(s.recs, b.id).at(-1);
      s.commit([['Old done', 8], ['New done', 7]].map(([title, n], i) => ({ id: 'aged' + i, kind: 'card', set: { board: b.id, column: c.id, pos: i, title, desc: '', priority: 'low', tags: [], finish: M.localDate(new Date(Date.now() - n * 864e5)) } })));
      document.querySelector('.hide-old').scrollIntoView(); await new Promise(r => setTimeout(r, 200))""")
    OLD = "return [document.querySelector('.hide-old').innerText, document.querySelector('.hide-old input').checked, [...document.querySelectorAll('.column:last-of-type .card h3')].map(x => x.textContent).join()]"
    shot("hide-old")
    seen = [page.js(OLD)]
    click(".hide-old input"); seen.append(page.js(OLD)); shot("show-old")
    click(".hide-old input"); seen.append(page.js(OLD))
    hid, all_ = ["Hide finished over 7 days ago (1)", True, "New done"], ["Hide finished over 7 days ago", False, "Old done,New done"]
    check("old finished cards are hidden until the box is unticked", seen == [hid, all_, hid], seen)
    found = page.js("const type = v => { const x = document.querySelector('.search input'); x.value = v; x.dispatchEvent(new Event('input', { bubbles: true })); }; type('old done'); const t = [...document.querySelectorAll('.board .card h3')].map(x => x.textContent).join(); type(''); return t")
    check("search finds hidden finished cards", found == "Old done", found)
    page.js("const s = await import('./js/store.js'); s.commit(['aged0', 'aged1'].map(id => ({ id, kind: 'card', set: { deleted: true } }))); document.querySelector('.board').scrollLeft = 0; await new Promise(r => setTimeout(r, 200))")

    # Real right-clicks, sent through the display component.
    def right(sel):
        x, y = page.js(f"const r = document.querySelector('{sel}').getBoundingClientRect(); return [r.x + Math.min(40, r.width / 2), r.y + Math.min(12, r.height / 2)]")
        for kind in ("mousePressed", "mouseReleased"): page.call("Input.dispatchMouseEvent", type=kind, x=x, y=y, button="right", clickCount=1)
        time.sleep(.3)
        return page.js("return [...document.querySelectorAll('.menu button')].map(b => b.firstChild.textContent).join()")
    def pick(label): page.js(f"[...document.querySelectorAll('.menu button')].find(b => b.firstChild.textContent === '{label}').click(); await new Promise(r => setTimeout(r, 150))")
    before, after = os.path.join(DATA, "menu-before.txt"), os.path.join(DATA, "menu-after.txt")
    page.js("const M = await import('./js/model.js'), s = await import('./js/store.js'), b = M.boards(s.recs)[0], c = M.columnsOf(s.recs, b.id)[0]; s.commit([{ id: 'menucard', kind: 'card', set: { board: b.id, column: c.id, pos: 1, title: 'Menu card', desc: '', priority: 'low', tags: [] } }])")
    menus = [right(".card[data-id=menucard]"), right(".column header h2"), right(".board-link"), right(".topbar"), right(".sidebar > .grow")]
    wanted = ["Open,Move to,Priority,Mark finished,Duplicate,Delete", "Add card,Edit column,Collapse,Add column", "Open,Edit board,Move up,Move down,Archive,Delete",
              "Add card,Add column,Add from To Do,Show calendar,Archived cards,Manage boards", "New board,Manage boards,Import Kanban Tasker"]
    check("right-click shows the app's own menus", menus == wanted and not os.path.exists(before), menus)
    right(".card[data-id=menucard]")
    shot("menu")
    pick("Priority"); pick("High")
    right(".card[data-id=menucard]"); pick("Move to"); shot("menu-move"); pick("In Progress")
    WHERE = "const s = await import('./js/store.js'), c = s.recs.menucard.v; return [c.priority, s.recs[c.column].v.name, !!c.finish, !!c.deleted]"
    moved = page.js(WHERE)
    right(".card[data-id=menucard]"); pick("Mark finished")
    done = page.js(WHERE)
    check("menu changes priority, moves and finishes a card", moved == ["high", "In Progress", False, False] and done == ["high", "Completed", True, False], [moved, done])
    page.js("document.querySelector('.board').scrollLeft = 9999; await new Promise(r => setTimeout(r, 200))")
    menus = [right(".card[data-id=menucard]"), right(".column:last-of-type header h2")]
    check("finished cards can be archived from the menus", menus == ["Open,Move to,Priority,Reopen,Duplicate,Archive,Delete", "Add card,Archive all cards,Edit column,Collapse,Add column"], menus)
    pick("Archive all cards")
    page.js("document.querySelector('[aria-label=\"Archived cards\"]').click(); await new Promise(r => setTimeout(r, 200))")
    shot("archive")
    kept = page.js("const n = document.querySelectorAll('.board .card').length, t = document.querySelector('dialog').innerText.includes('Menu card'); document.querySelector('dialog [aria-label=\"Restore Menu card\"]').click(); document.querySelector('dialog .icon-btn').click(); return [n, t]")
    check("the archive keeps the card and gives it back", kept == [0, True] and page.js(WHERE) == ["high", "Completed", True, False] and page.js("return !!document.querySelector('.card[data-id=menucard]')"), [kept, page.js(WHERE)])
    page.js('''const M = await import('./js/model.js'), s = await import('./js/store.js'), b = M.boards(s.recs)[0], c = M.columnsOf(s.recs, b.id)[0], day = n => M.localDate(new Date(Date.now() + n * 864e5));
      s.commit([['Late one', -2], ['Due now', 0], ['Due soon', 3], ['Far off', 20]].map(([title, n], i) => ({ id: 'due' + 'abcd'[i], kind: 'card', set: { board: b.id, column: c.id, pos: 10 + i, title, desc: '', priority: 'low', tags: [], due: day(n) } })));
      document.querySelector('.today-link').click(); await new Promise(r => setTimeout(r, 200))''')
    shot("today")
    today = page.js("return [document.querySelector('.today-link .count').textContent, [...document.querySelectorAll('.today-list section')].map(s => s.querySelector('h2').firstChild.textContent + ':' + [...s.querySelectorAll('.card h3')].map(x => x.textContent)).join('|')]")
    check("Today gathers what is due", today == ["2", "Overdue:Late one|Today:Due now|Next 7 days:Due soon"], today)
    left = page.js("document.querySelector('[aria-label=\"Mark Late one finished\"]').click(); await new Promise(r => setTimeout(r, 200)); const n = document.querySelectorAll('.today-list .card').length; const s = await import('./js/store.js'); s.commit(['duea', 'dueb', 'duec', 'dued'].map(id => ({ id, kind: 'card', set: { deleted: true } }))); document.querySelector('.board-link').click(); await new Promise(r => setTimeout(r, 200)); return [n, !!document.querySelector('.board')]")
    check("cards can be finished from Today", left == [2, True], left)
    page.js("document.querySelector('.card[data-id=menucard]').focus(); await new Promise(r => setTimeout(r, 400)); document.querySelector('.card[data-id=menucard]').dispatchEvent(new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: '' }))")
    for key in ("ArrowUp", "Enter"): page.call("Input.dispatchKeyEvent", type="keyDown", key=key, code=key, windowsVirtualKeyCode={"ArrowUp": 38, "Enter": 13}[key], text="\r" if key == "Enter" else ""); page.call("Input.dispatchKeyEvent", type="keyUp", key=key, code=key)
    time.sleep(.3)
    check("menus work from the keyboard", page.js(WHERE)[3] and not page.js("return !!document.querySelector('.menu')"), page.js(WHERE))
    page.js("const i = document.querySelector('.search input'); i.value = 'helo wrld'; i.focus(); i.select()")
    right(".search input")
    seen = [open(f).read() if os.path.exists(f) else "none" for f in (before, after)]
    check("text boxes keep only editing commands", "copy" in seen[1] and "paste" in seen[1] and not any(x in seen[1].lower() for x in ("save", "print", "reload", "inspect", "share")), seen)
    page.js("document.querySelector('.search input').value = ''")

    page.js('''const M = await import('./js/model.js'), s = await import('./js/store.js');
      for (const n of ['Extra one', 'Extra two']) s.commit(M.newBoardChanges(s.recs, n));
      window.names = () => [...document.querySelectorAll('.board-link .name')].map(x => x.textContent).join();
      window.act = l => document.querySelector(`dialog [aria-label="${l}"]`).click();
      document.querySelector('[aria-label="Manage boards"]').click(); await new Promise(r => setTimeout(r, 200))''')
    shot("manage")
    order = page.js("const a = names(); act('Move Extra two up'); const b = names(); act('Move Extra two to the top'); const c = names(), f = document.activeElement.getAttribute('aria-label'); act('Move Extra two down'); act('Move Extra two down'); return [a, b, c, f, names()]")
    check("boards are put in order with buttons", order == ["Desk,Extra one,Extra two", "Desk,Extra two,Extra one", "Extra two,Desk,Extra one", "Move Extra two down", "Desk,Extra one,Extra two"], order)
    check("boards can't be dragged in the list", page.js("return !document.querySelector('.sidebar [draggable=true]')"))
    page.js("act('Archive Extra one')")
    archived = page.js("return [names(), document.querySelector('.manage').innerText.includes('Restore')]")
    check("archiving hides a board", archived == ["Desk,Extra two", True], archived)
    check("restoring brings it back", page.js("act('Restore Extra one'); return names()") == "Desk,Extra two,Extra one")
    page.js("act('Archive Extra one'); act('Archive Extra two'); document.querySelector('dialog .icon-btn').click()")

    # The connector, used as an assistant uses it.
    class Mcp:
        def __init__(self):
            self.p = subprocess.Popen([os.path.join(OUT, "KanbanAhConnector.exe")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=ENV)
            self.n = 0
        def raw(self, text):
            self.p.stdin.write(text.encode() + b"\n"); self.p.stdin.flush()
            return json.loads(self.p.stdout.readline())
        def ask(self, method, **params):
            self.n += 1
            r = self.raw(json.dumps({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params}, ensure_ascii=False))
            assert r["id"] == self.n, r
            return r["result"] if "result" in r else r["error"]
        def tool(self, name, **args):
            r = self.ask("tools/call", name=name, arguments=args)
            return (r["isError"], r["content"][0]["text"] if r["isError"] else json.loads(r["content"][0]["text"]))
    mcp = Mcp()
    check("an unknown first request is refused, so newer clients fall back", mcp.ask("server/discover")["code"] == -32601)
    hello = mcp.ask("initialize", protocolVersion="2025-06-18", capabilities={}, clientInfo={"name": "claude-code", "version": "1"})
    mcp.p.stdin.write(b'{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    check("connector introduces itself", hello["protocolVersion"] == "2025-06-18" and hello["serverInfo"]["version"] == "1.4.1" and "list_boards" in hello["instructions"], hello["serverInfo"])
    check("connector survives nonsense", mcp.raw("{nonsense")["error"]["code"] == -32700 and mcp.ask("ping") == {})
    tools = mcp.ask("tools/list")["tools"]
    check("connector lists its tools", len(tools) == 6 and all(t["inputSchema"]["type"] == "object" for t in tools), [t["name"] for t in tools])
    off = mcp.tool("list_boards")
    check("assistants are refused until the user allows them", off[0] and "turned off" in off[1], off)
    page.js("[...document.querySelectorAll('.side-action')].at(-1).click(); await new Promise(r => setTimeout(r, 300)); press('Choose boards and connect'); await new Promise(r => setTimeout(r, 300)); document.querySelector('dialog input').click(); await new Promise(r => setTimeout(r, 400))")
    empty = mcp.tool("list_boards")
    check("allowed, but no board is shared by itself", empty == (False, {"boards": []}), empty)
    page.js("document.querySelector('dialog .todo-list input').click(); await new Promise(r => setTimeout(r, 200))")
    shot("connect")
    check("settings show how to connect", all(x in page.js("return document.querySelector('dialog').innerText") for x in ("claude mcp add --scope user kanbanah -- ", "codex mcp add kanbanah -- ", "KanbanAhConnector.exe")))
    page.js("document.querySelector('dialog .icon-btn').click()")
    boards = mcp.tool("list_boards")
    check("the ticked board can be used", not boards[0] and [b["name"] for b in boards[1]["boards"]] == ["Desk"], boards)
    added = mcp.tool("add_card", board="Desk", title="Prüfen 日本 🎉", description="line 1\nline 2", column="To Do")
    seen = page.js("const s = await import('./js/store.js'), c = Object.values(s.recs).find(r => r.v.title?.startsWith('Prüfen')); return [c.v.title, c.v.desc, s.recs[c.v.column].v.name, [...document.querySelectorAll('.card h3')].some(x => x.textContent === c.v.title)]")
    check("Claude adds a card, shown at once", not added[0] and seen == ["Prüfen 日本 🎉", "line 1\nline 2", "To Do", True], [added, seen])
    moved = mcp.tool("move_card", card=added[1]["card"]["id"], column="Completed")
    time.sleep(1.6)
    notice = page.js("return document.querySelector('#toasts').innerText")
    shot("assistant")
    check("Claude moves the card, and the user can undo", moved[1]["card"].get("finished") and "Claude made 2 changes" in notice and "Undo" in notice, notice)
    script = subprocess.run([os.path.join(OUT, "KanbanAhConnector.exe"), "get_card", "-"], input=json.dumps({"card": added[1]["card"]["id"]}).encode(), capture_output=True, env=ENV)
    wrong = subprocess.run([os.path.join(OUT, "KanbanAhConnector.exe"), "get_card", "{}"], capture_output=True, env=ENV)
    check("scripts can use it too", script.returncode == 0 and json.loads(script.stdout)["column"] == "Completed" and wrong.returncode == 1, [script.stderr, wrong.stderr])

    for h in windows(app.pid): user32.PostMessageW(h, 0x112, 0xF060, 0)  # what the X button sends
    time.sleep(.5)
    check("close button hides, app keeps running", app.poll() is None and not visible(app.pid))
    others = [Mcp() for _ in range(5)]
    results = []
    threads = [threading.Thread(target=lambda m=m: results.extend(m.tool("add_card", board="Desk", title="At once")[0] for _ in range(4))) for m in others]
    for t in threads: t.start()
    for t in threads: t.join()
    count = page.js("const s = await import('./js/store.js'); return Object.values(s.recs).filter(r => r.v.title === 'At once').length")
    check("five assistants at once, window hidden", results == [False] * 20 and count == 20, [results.count(False), count])
    page.js("await (await import('./js/host.js')).call('setAssistants', { on: false })")
    off = mcp.tool("list_boards")
    check("switching it off cuts everyone off", off[0] and "turned off" in off[1], off)
    for m in [mcp, *others]: m.p.stdin.close()
    check("connector ends with its assistant", all(m.p.wait(5) == 0 for m in [mcp, *others]))
    page.js("const s = await import('./js/store.js'); s.commit(Object.values(s.recs).filter(r => r.kind === 'card' && !r.v.deleted).map(r => ({ id: r.id, kind: 'card', set: { deleted: true } })))")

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

    # Counted in the app's own ticks, because a busy PC stretches the seconds.
    time.sleep(5)  # lets the sync for earlier edits finish
    page.js("window.ticks = 0; chrome.webview.addEventListener('message', e => { if (e.data.event === 'tick') window.ticks++; }); cloud.gets = 0")
    time.sleep(33)
    idle_syncs, ticks = page.js("return [cloud.gets, ticks]")
    check("keeps syncing with nobody touching it", ticks >= 4 and ticks // 3 <= idle_syncs <= ticks // 3 + 1, f"{idle_syncs} syncs in {ticks} ticks, one per 3 expected")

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
    brought = page.js("return document.querySelector('h1')?.textContent ?? document.body.innerText")
    check("boards made under the old name are brought over", brought == "Renamed on phone" and os.path.isdir(os.path.join(OLD, "WebView")), brought)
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
