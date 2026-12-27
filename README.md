# KanbanAh

A kanban app for Windows and iPhone that keeps your boards in your own OneDrive.
There is no KanbanAh server or account. It works offline, and it can import your
boards from Kanban Tasker.

[Download the Windows installer](https://github.com/bbbq0/KanbanAh/releases/latest/download/KanbanAh-Setup.exe) ·
[Open on iPhone](https://bbbq0.github.io/KanbanAh/)

![A board with columns of cards](docs/media/board.png)

| | | |
|---|---|---|
| ![The card editor](docs/media/card.png)<br>**Cards** · priority, tags, dates and reminders | ![Due dates grouped by day](docs/media/calendar.png)<br>**Calendar** · everything with a due date | ![A board on an iPhone-sized screen](docs/media/phone.png)<br>**iPhone** · press and hold to move a card |

## Features

- Several boards with notes; add, rename, reorder, collapse and delete columns; card limits
- Cards with description, priority, tags, start/due/finish dates, due time and reminder
- Drag with the mouse, or press and hold on a touch screen. Alt+arrow keys also move the focused card
- Search, priority filter, calendar of due dates, light and dark themes, undo for deletions
- Import of Kanban Tasker databases, plus backup and restore
- Sync through your personal OneDrive, merged field by field

## Install

### Windows

Run [KanbanAh-Setup.exe](https://github.com/bbbq0/KanbanAh/releases/latest/download/KanbanAh-Setup.exe).
It installs for your Windows account without an administrator password. Run a
newer installer to update, and use **Settings > Apps** in Windows to uninstall.

The installer is not signed with a publisher certificate yet, so Windows may
say it is from an unknown publisher. It needs 64-bit Windows 10 version 1903 or
later. Microsoft's WebView2 Runtime, which draws the window, is installed if your
PC lacks it.

- The **X** button hides the window. The app keeps syncing and reminding. Click the
  icon by the clock to open it, or right-click it for **Sync now** and **Quit**.
- Windows may tuck the icon under the **^** arrow. Drag it out to keep it visible.
- **Settings > Start with Windows** starts it hidden each time you sign in.
- Boards and the encrypted sign-in are stored in `%LOCALAPPDATA%\KanbanAh`.
- Boards from Kanban Sync, the app's name before 1.0, are copied over on first start.

### iPhone

Open <https://bbbq0.github.io/KanbanAh/> in Safari, then choose **Share > Add to
Home Screen**. Open it from the new icon before connecting OneDrive, because
Safari and the installed app keep separate data.

The source of a native iPhone app is in [ios/](ios/). It has not been compiled or
tested yet, so expect to fix things. Apple only allows signed apps
on an iPhone, so it can't be downloaded and installed directly. With a Mac, open
`ios/KanbanAh.xcodeproj` in Xcode, choose your team and press **Run**. Putting it
in the App Store needs a paid Apple developer account.

| | Home Screen app | Native app |
|---|---|---|
| Installs from | Safari | Xcode, or the App Store once published |
| OneDrive sign-in | 24 hours, then renewed with a quick redirect | 90 days, renewed on every use |
| Reminders | While the app is open | Also while the app is closed |

## Connect OneDrive

Open **Settings** and follow the three steps under **OneDrive**. Microsoft needs
the app to be registered once. The guide opens the right page, gives you each
value to copy, and connects.

- Registrations must live in a Microsoft directory. If your account has none, a
  free Azure account normally creates one. Microsoft may ask for a phone number
  and a payment card to verify you.
- One registration covers every device and every user. On the next device, add the
  address shown in its Settings to the same registration and use the same client ID.
- To ship a build that skips these steps, put the client ID in [js/config.js](js/config.js).
  It is a public identifier, not a secret.
- The registration's name becomes the folder name in OneDrive. The app can only
  open that folder.

## Import from Kanban Tasker

Choose **Import Kanban Tasker** and pick `ktdatabase.db`. Import on one device
only; sync carries the boards to the others.

- Easiest source: use Kanban Tasker's own OneDrive backup, then take
  `ktdatabase.db` from the `Kanban Tasker` folder in OneDrive.
- Or on the PC: `%LOCALAPPDATA%\Packages`, in the Kanban Tasker folder, under
  `LocalState`. Close Kanban Tasker first. If there is also a
  `ktdatabase.db-wal` file, select both files together, as it holds the newest changes.

The file is only read, never changed. Kanban Tasker writes dates in the PC's
regional format, so check the date order shown in the import window.

## How it works

- **Screens.** Both apps show the same HTML, CSS and JavaScript, with no framework
  or build step. The Windows app is a small C# program around WebView2. The
  iPhone app is Swift around WKWebView.
- **Sync.** Every device keeps a full copy. Sync downloads one JSON file, merges it and
  uploads it if something was missing. A version check stops two devices from
  overwriting each other.
- **Conflicts** are settled per field: a title changed on the PC and a due date
  changed on the phone both survive. For the same field, the later edit wins.
- **Timing.** The PC syncs every minute while the app runs, hidden or not, and after
  waking or reconnecting. An iPhone syncs when the app opens, after a change, and
  every minute while it is on screen.
- **Sign-in.** On the PC it lasts 90 days and is renewed every time it is used, so it
  continues as long as the app runs at least once in 90 days. Changing your
  Microsoft password or removing the app's access ends it.

### Known limits

- Not yet tried with a real OneDrive account or on a physical iPhone. Sync is
  tested against stand-ins for Microsoft's sign-in and file services.
- The native iPhone app is untested. The Home Screen app was checked at phone size in Edge.
- Boards can't be shared between people.
- Deleted cards are hidden, not erased, so deletions can sync. Their text stays in
  `kanban-data.json`.

## Build

**Windows.** Install Visual Studio 2022 or its Build Tools, then run from the repository root:

```powershell
.\build.cmd
```

This makes `build\KanbanAh\` and `build\KanbanAh-Setup.exe`. The first run downloads
Microsoft's [WebView2 package](https://www.nuget.org/packages/Microsoft.Web.WebView2)
and the [Inno Setup](https://jrsoftware.org/isinfo.php) compiler into `build\packages`.

**iPhone.** On a Mac with Xcode 16 or later, run `sh ios/build.sh`.

**In a browser.** Run `serve.cmd` (needs Python) and open <http://localhost:8765/>.

### Tests

| Command | What it checks |
|---|---|
| `python tests\run.py` | Database import, merging and sync, in headless Edge |
| `python desktop\test.py <folder>` | The Windows program: tray, hidden sync, sign-in, restarts |
| `desktop\test-installer.ps1 <folder>` | Install, update while running, uninstall |
| `sh ios/test.sh` | The iPhone app in the simulator |

`desktop\build.ps1 -Test -Out <folder>` makes the copy the two Windows tests use.
`desktop\test.py` takes the `KanbanAhTest` folder inside it.

## Source layout

| Path | Contents |
|---|---|
| [js/model.js](js/model.js), [js/store.js](js/store.js) | Records, merging, ordering, on-device storage |
| [js/onedrive.js](js/onedrive.js), [js/setup.js](js/setup.js) | Sign-in, sync and the guided setup |
| [js/sqlite.js](js/sqlite.js), [js/importer.js](js/importer.js) | Reading Kanban Tasker databases |
| [js/app.js](js/app.js), [js/ui.js](js/ui.js), [js/drag.js](js/drag.js) | Screens, dialogs, dragging |
| [js/host.js](js/host.js) | Link between the screens and the native apps |
| [sw.js](sw.js) | Offline support for the Home Screen app |
| [desktop/](desktop/) | Windows app, installer, build script and tests |
| [ios/](ios/) | iPhone app, build script and simulator checks |

KanbanAh is not affiliated with Kanban Tasker or Microsoft.
