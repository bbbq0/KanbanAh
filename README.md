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

- Several boards with notes; add, rename, reorder, collapse and delete columns. No limit on boards, columns or cards
- Order, archive and restore boards in **Manage boards**, the list button above the boards.
  Archived boards keep their cards, but leave the list and the calendar and send no reminders
- Cards with description, priority, tags, start/due/finish dates, due time and reminder
- Drag with the mouse, or press and hold on a touch screen. Alt+arrow keys also move the focused card
- Right-click menus for cards, columns and boards: move, finish, duplicate, archive and more
- **Today**: everything overdue, due today or due in the next 7 days, across all boards
- Cards finished over 7 days ago are hidden. Untick **Hide finished over 7 days ago** at the top
  of a finished column to show them; it applies to that board on all your devices
- Archive finished cards, one by one or all at once, and restore them from **Archived cards**
- Search, priority filter, calendar of due dates, light and dark themes, undo for deletions
- Pick tasks from Microsoft To Do; finishing the card completes the task, and the other way round
- Claude and Codex can read, add, edit and move cards on boards you choose (Windows)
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
- Boards are saved in `Documents\KanbanAh\kanban-data.json`, about a second after each
  change. **Settings > Open folder** shows it. The file is merged, never just
  overwritten, and a reinstalled app picks its boards up from it.
- The app's working copy and the encrypted sign-in are in `%LOCALAPPDATA%\KanbanAh`.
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
  open that folder. It also asks for access to your To Do tasks.

## Add tasks from Microsoft To Do

Connect as above, then choose **Add from To Do**, pick a list, tick tasks and choose
a column.

- The card keeps the title, notes, steps, categories (as tags), importance, start and
  due dates, and the date the task was created.
- When the card is finished, by moving it to a finished column or giving it a finish
  date, the task is completed in To Do. Reopening the card reopens the task, except
  for repeating tasks.
- Completing or reopening the task in To Do does the same to the card, within about a
  minute while KanbanAh runs. Other edits are not synced in either direction.
- Tasks on a board get the line **Added to KanbanAh** at the end of their notes in To Do,
  and the picker hides them unless you choose **Added** or **All open tasks**. Deleting
  the card removes the line. The rest of the notes is kept as it was.
- Reminders stay in To Do, so you are not reminded twice. The card shows their time.
- Files stay in To Do. Moving a task to another list there breaks its link to the card.

## Connect Claude and GPT

On Windows, assistants can keep a board up to date while they work on a project
with you. Open **Settings > Choose boards and connect**, switch it on, tick the
boards they may use, and connect your app. The easiest way is to copy the sentence shown
there into a Claude Code or Codex chat, which then sets itself up. By hand:

| App | How |
|---|---|
| Claude Code | `claude mcp add --scope user kanbanah -- "<path>\KanbanAhConnector.exe"` |
| Codex, and the ChatGPT desktop app, which shares Codex's setup | `codex mcp add kanbanah -- "<path>\KanbanAhConnector.exe"` |
| Claude desktop app | Add the program to `claude_desktop_config.json` |

- It is off until you switch it on, separately on each PC. The ticks on boards sync.
- Assistants can list boards, read them, and add, edit and move cards. They can't delete
  cards, change boards or see boards you haven't ticked. Archived boards are never shown.
- Changes appear at once with an **Undo** button, and sync like your own.
- KanbanAh must be running; its window can be hidden.
- The connector talks to KanbanAh through a Windows named pipe that only your account
  can open. No network port is opened.
- What an assistant reads goes to its provider, like the rest of your chat.
- The ChatGPT website can't connect, because it can't reach programs on your PC.

### Use it from scripts

The same program answers single requests and prints JSON. Run it with `--help` for the
list of tools; [js/tools.json](js/tools.json) describes their inputs.

```powershell
$kanban = "$env:LOCALAPPDATA\Programs\KanbanAh\KanbanAhConnector.exe"
& $kanban list_boards
'{"board": "Website", "title": "Check the backup"}' | & $kanban add_card -
```

The exit code is 0 if it worked, 1 if KanbanAh refused or could not be reached, and 2 for
bad usage.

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

- The Windows app has been used with a real OneDrive and To Do account. Nothing has
  been tried on a physical iPhone yet.
- The native iPhone app is untested. The Home Screen app was checked at phone size in Edge.
- Update every device: versions before 1.3 still show archived cards on their board.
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
| `python tests\run.py` | Database import, merging, sync, To Do and the boards file, in headless Edge |
| `python desktop\test.py <folder>` | The Windows program: tray, hidden sync, sign-in, assistants, restarts |
| `desktop\test-installer.ps1 <folder>` | Install, update while running, uninstall |
| `sh ios/test.sh` | The iPhone app in the simulator |

`desktop\build.ps1 -Test -Out <folder>` makes the copy the two Windows tests use.
`desktop\test.py` takes the `KanbanAhTest` folder inside it.

## Source layout

| Path | Contents |
|---|---|
| [js/model.js](js/model.js), [js/store.js](js/store.js) | Records, merging, ordering, on-device storage |
| [js/onedrive.js](js/onedrive.js), [js/setup.js](js/setup.js) | Sign-in, sync and the guided setup |
| [js/todo.js](js/todo.js) | Microsoft To Do |
| [js/api.js](js/api.js), [js/tools.json](js/tools.json), [js/connect.js](js/connect.js) | What assistants can do, its description, and the settings for it |
| [desktop/Connector.cs](desktop/Connector.cs), [desktop/ApiServer.cs](desktop/ApiServer.cs) | The connector (an MCP server) and the app's side of it |
| [js/file.js](js/file.js) | The boards file in Documents (Windows) |
| [js/sqlite.js](js/sqlite.js), [js/importer.js](js/importer.js) | Reading Kanban Tasker databases |
| [js/app.js](js/app.js), [js/ui.js](js/ui.js), [js/menu.js](js/menu.js), [js/drag.js](js/drag.js) | Screens, dialogs, menus, dragging |
| [js/host.js](js/host.js) | Link between the screens and the native apps |
| [sw.js](sw.js) | Offline support for the Home Screen app |
| [desktop/](desktop/) | Windows app, installer, build script and tests |
| [ios/](ios/) | iPhone app, build script and simulator checks |

KanbanAh is not affiliated with Kanban Tasker or Microsoft.
