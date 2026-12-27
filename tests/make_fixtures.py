"""Creates Kanban Tasker-style databases with real SQLite, for tests/index.html.

Also draws the app icons (python make_fixtures.py --icons).
"""
import json, os, shutil, sqlite3, struct, sys, zlib

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "fixtures")

TASKS = """CREATE TABLE "tblTasks" (
    "Id" INTEGER NOT NULL CONSTRAINT "PK_tblTasks" PRIMARY KEY AUTOINCREMENT,
    "BoardId" INTEGER NOT NULL, "DateCreated" TEXT NULL, "Title" TEXT NULL, "Description" TEXT NULL,
    "Category" TEXT NULL, "ColumnIndex" INTEGER NOT NULL, "ColorKey" TEXT NULL, "Tags" TEXT NULL)"""
LATER = ["DueDate", "StartDate", "FinishDate", "TimeDue", "ReminderTime"]
BOARDS = 'CREATE TABLE tblBoards (Id INTEGER PRIMARY KEY AUTOINCREMENT, Name NVARCHAR(2048) NULL, Notes NVARCHAR(2048) NULL)'
COLUMNS = """CREATE TABLE "tblColumns" ("Id" INTEGER NOT NULL, "BoardId" INTEGER NOT NULL, "ColumnName" TEXT,
    "Position" INTEGER NOT NULL, "MaxTaskLimit" INTEGER NOT NULL, CONSTRAINT "PK_tblColumns" PRIMARY KEY("Id" AUTOINCREMENT))"""


def make(name, page_size=4096, columns=True, encoding="UTF-8", extra=0):
    path = os.path.join(OUT, name)
    for suffix in ("", "-wal", "-shm"):
        if os.path.exists(path + suffix):
            os.remove(path + suffix)
    db = sqlite3.connect(path)
    db.execute(f"PRAGMA page_size={page_size}")
    db.execute(f'PRAGMA encoding="{encoding}"')
    db.execute(BOARDS)
    db.execute(TASKS)
    # Row written before the date columns existed, so its record is short.
    db.execute("INSERT INTO tblBoards VALUES (1,'Work','Main board'),(7,'Home é 日本 🎉',NULL)")
    db.execute("INSERT INTO tblTasks VALUES (1,1,'8/6/2021 5:06:19 PM','Old card','','Backlog',0,'Low','')")
    for c in LATER:
        db.execute(f'ALTER TABLE tblTasks ADD COLUMN "{c}" TEXT NULL')
    q = "INSERT INTO tblTasks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    db.execute(q, (2, 1, "8/7/2021 9:00:00 AM", "Second", "x" * 50000 + "END", "In Progress", 1, "High", "a,b, c,a",
                   "8/25/2021 12:00:00 AM -04:00", "8/20/2021 12:00:00 AM -04:00", "", "8/7/2021 5:30:00 PM -04:00", "15 Minutes Before"))
    db.execute(q, (3, 1, "8/7/2021 9:00:00 AM", "First", "日本語", "In Progress", 0, "Medium", None, None, None, None, None, "None"))
    db.execute(q, (4, 7, "12/31/2021 11:59:59 PM", "Renamed column", "", "Somewhere else", 0, None, "", "", "", "1/2/2022 12:00:00 AM +00:00", "", ""))
    db.execute(q, (5, 99, "8/7/2021 9:00:00 AM", "Orphan", "", "Backlog", 0, "Low", "", "", "", "", "", ""))
    for i in range(extra):
        db.execute(q, (100 + i, 1, "8/7/2021 9:00:00 AM", f"Bulk {i}", "d" * (i * 7 % 6000), "Backlog", i + 1, "Low", "", "", "", "", "", ""))
    if columns:
        db.execute(COLUMNS)
        for b in (1, 7):
            for i, n in enumerate(["Backlog", "To Do", "In Progress", "Review", "Completed"]):
                db.execute("INSERT INTO tblColumns (BoardId,ColumnName,Position,MaxTaskLimit) VALUES (?,?,?,?)", (b, n, i, 10 if b == 1 else 3))
    db.commit()
    return db, path


def fixtures():
    os.makedirs(OUT, exist_ok=True)
    make("basic.db")[0].close()
    make("old.db", columns=False)[0].close()
    make("utf16.db", encoding="UTF-16le")[0].close()
    for size in (512, 1024, 65536):
        make(f"big{size}.db", page_size=size, extra=1500)[0].close()
    db, path = make("big4096.db", extra=1500)
    db.row_factory = sqlite3.Row
    with open(os.path.join(OUT, "big.json"), "w", encoding="utf-8") as f:
        rows = db.execute("SELECT * FROM tblTasks ORDER BY Id")
        json.dump([{k.lower(): r[k] for k in r.keys()} for r in rows], f)
    db.close()

    # A copy taken while Kanban Tasker was open: the newest changes are only in the -wal file.
    db, path = make("live.db")
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA wal_autocheckpoint=0")
    db.execute("UPDATE tblBoards SET Name='Work (from wal)' WHERE Id=1")
    db.commit()
    shutil.copy(path, os.path.join(OUT, "wal.db"))
    shutil.copy(path + "-wal", os.path.join(OUT, "wal.db-wal"))
    db.close()
    os.remove(path)


def icons():
    def png(size):
        s = 4  # supersampling
        cols = [(0.22, 0.24, 0.76), (0.42, 0.24, 0.58), (0.62, 0.24, 0.45)]
        def inside(x, y):
            for i, (left, top, bottom) in enumerate(cols):
                if left <= x <= left + 0.16 and top <= y <= bottom:
                    r = 0.03
                    cx = min(max(x, left + r), left + 0.16 - r)
                    cy = min(max(y, top + r), bottom - r)
                    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
            return False
        raw = bytearray()
        for y in range(size):
            raw.append(0)
            for x in range(size):
                hits = sum(inside((x + (a + .5) / s) / size, (y + (b + .5) / s) / size) for a in range(s) for b in range(s)) / (s * s)
                raw += bytes(round(c + (255 - c) * hits) for c in (31, 95, 191))
        chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
        return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")
    for size in (180, 192, 512):
        with open(os.path.join(HERE, "..", "icons", f"icon-{size}.png"), "wb") as f:
            f.write(png(size))


if __name__ == "__main__":
    icons() if "--icons" in sys.argv else fixtures()
