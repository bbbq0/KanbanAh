"""Runs tests/tests.js in headless Edge and prints the result. Makes the fixtures first if needed."""
import functools, http.server, os, queue, subprocess, sys, tempfile, threading

HERE = os.path.dirname(os.path.abspath(__file__))
EDGE = os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe")


results = queue.Queue()


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass

    def do_POST(self):
        results.put(self.rfile.read(int(self.headers["Content-Length"])).decode())
        self.send_response(204)
        self.end_headers()


Quiet.extensions_map[".js"] = "text/javascript"
if not os.path.exists(os.path.join(HERE, "fixtures", "big.json")):
    subprocess.run([sys.executable, os.path.join(HERE, "make_fixtures.py")], check=True)
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=os.path.dirname(HERE)))
threading.Thread(target=server.serve_forever, daemon=True).start()
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
    edge = subprocess.Popen([EDGE, "--headless=new", "--disable-gpu", "--no-first-run", f"--user-data-dir={profile}", f"http://127.0.0.1:{server.server_port}/tests/?report"], stderr=subprocess.DEVNULL)
    try:
        text = results.get(timeout=90)
    except queue.Empty:
        text = "The tests did not finish."
    edge.terminate()
    edge.wait()
server.shutdown()
print(text)
sys.exit("ALL PASSED" not in text)
