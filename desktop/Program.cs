// KanbanAh for Windows: hosts the app's screens in a native window, keeps
// running in the notification area, and holds the OneDrive sign-in.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

[assembly: System.Reflection.AssemblyTitle("KanbanAh")]
[assembly: System.Reflection.AssemblyProduct("KanbanAh")]
[assembly: System.Reflection.AssemblyCompany("bbbq0")]
[assembly: System.Reflection.AssemblyVersion("1.3.1.0")]
// Without this, .NET falls back to TLS 1.0, which Microsoft's sign-in refuses.
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8", FrameworkDisplayName = ".NET Framework 4.8")]

static class Program
{
#if TEST
    public static readonly string Id = Environment.GetEnvironmentVariable("KANBAN_TEST_ID") ?? "KanbanAhTest";
    public const int TickMs = 5000;
    public static readonly string Data = Environment.GetEnvironmentVariable("KANBAN_TEST_DATA") ?? Path.Combine(Path.GetTempPath(), Id);
    static readonly string OldData = Environment.GetEnvironmentVariable("KANBAN_TEST_OLD") ?? "";
    const string OldId = "KanbanSyncTest";
    public static readonly string Documents = Path.Combine(Data, "Documents");
#else
    public const string Id = "KanbanAh";
    public const int TickMs = 20000;
    public static readonly string Data = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KanbanAh");
    // The app was called Kanban Sync before 1.0.
    const string OldId = "KanbanSync";
    static readonly string OldData = Path.Combine(Path.GetDirectoryName(Data), OldId);
    public static readonly string Documents = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "KanbanAh");
#endif

    [STAThread]
    static void Main(string[] args)
    {
        bool first;
        using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\" + Id + ".Show"))
        using (var quit = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\" + Id + ".Quit"))
        using (var mutex = new Mutex(true, @"Local\" + Id, out first))
        {
            if (Array.IndexOf(args, "--quit") >= 0)
            {
                // Used by the installer: close the running app and wait until it is gone.
                if (first) return;
                quit.Set();
                try { mutex.WaitOne(15000); } catch (AbandonedMutexException) { }
                return;
            }
            if (!first)
            {
                // During a restart the old copy may still be closing.
                if (Array.IndexOf(args, "--restart") >= 0)
                {
                    try { first = mutex.WaitOne(10000); } catch (AbandonedMutexException) { first = true; }
                }
                if (!first) { show.Set(); return; }
            }
            Directory.CreateDirectory(Data);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            if (!BringOldBoards()) return;
            Application.ThreadException += (s, e) => Log(e.Exception);
            var form = new MainForm(Array.IndexOf(args, "--hidden") >= 0);
            var wait = ThreadPool.RegisterWaitForSingleObject(show, (s, t) => form.Post(form.Reveal), null, -1, false);
            var end = ThreadPool.RegisterWaitForSingleObject(quit, (s, t) => form.Post(form.Quit), null, -1, false);
            Application.Run(form);
            wait.Unregister(null);
            end.Unregister(null);
        }
    }

    /// <summary>First start after the rename: copy the boards over. The old folder stays as it is.</summary>
    static bool BringOldBoards()
    {
        string from = Path.Combine(OldData, "WebView"), to = Path.Combine(Data, "WebView"), part = to + ".new";
        if (Directory.Exists(to) || OldData.Length == 0 || !Directory.Exists(from)) return true;
        while (true)
        {
            Mutex old;
            bool running = Mutex.TryOpenExisting(@"Local\" + OldId, out old);
            if (running) old.Dispose();
            else
            {
                // Its display component can hold the files for a moment longer.
                for (int i = 0; i < 20; i++)
                {
                    try
                    {
                        // Held until the component has written everything. Deleting it fails while in use.
                        File.Delete(Path.Combine(from, "EBWebView", "lockfile"));
                        if (Directory.Exists(part)) Directory.Delete(part, true);
                        CopyFolder(from, part);
                        Directory.Move(part, to);
                        MoveAutoStart();
                        return true;
                    }
                    catch (Exception e) when (e is IOException || e is UnauthorizedAccessException) { if (i == 19) Log(e); Thread.Sleep(500); }
                }
            }
            string text = running ? "Kanban Sync is now KanbanAh.\n\nTo bring your boards over, quit Kanban Sync first: right-click its icon by the clock and choose Quit. Then choose Retry."
                : "Your boards from Kanban Sync could not be copied yet, because their files are in use. Restarting the PC should help.";
            if (MessageBox.Show(text, "KanbanAh", MessageBoxButtons.RetryCancel) != DialogResult.Retry) return false;
        }
    }

    static void CopyFolder(string from, string to)
    {
        Directory.CreateDirectory(to);
        foreach (string f in Directory.GetFiles(from))
            if (Path.GetFileName(f) != "lockfile") File.Copy(f, Path.Combine(to, Path.GetFileName(f)));
        foreach (string d in Directory.GetDirectories(from))
            if (!Path.GetFileName(d).EndsWith("Cache", StringComparison.OrdinalIgnoreCase) && Path.GetFileName(d) != "Crashpad")
                CopyFolder(d, Path.Combine(to, Path.GetFileName(d)));
    }

    static void MoveAutoStart()
    {
        using (var k = Registry.CurrentUser.CreateSubKey(MainForm.RunKey))
        {
            if (k.GetValue(OldId) == null) return;
            k.DeleteValue(OldId);
            MainForm.SetAutoStart(true);
        }
    }

    public static void Log(Exception e)
    {
        try
        {
            string path = Path.Combine(Data, "log.txt");
            if (File.Exists(path) && new FileInfo(path).Length > 500000) File.Delete(path);
            File.AppendAllText(path, DateTime.Now.ToString("s") + " " + e + Environment.NewLine);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}

/// <summary>The boards file in Documents. A stamp says which version of it a caller has seen.</summary>
static class DataFile
{
    static readonly string path = Path.Combine(Program.Documents, "kanban-data.json");

    static string Stamp()
    {
        var f = new FileInfo(path);
        return f.Exists ? f.LastWriteTimeUtc.Ticks + "/" + f.Length : null;
    }

    /// <summary>Includes the text only if the file is not the version already seen.</summary>
    public static object Read(string seen)
    {
        string stamp = Stamp();
        var r = new Dictionary<string, object> { { "path", path }, { "stamp", stamp } };
        if (stamp != null && stamp != seen) r["text"] = File.ReadAllText(path);
        return r;
    }

    /// <summary>Returns the new stamp, or null if the file changed since it was read.</summary>
    public static string Write(string text, string seen)
    {
        if (Stamp() != seen) return null;
        Directory.CreateDirectory(Program.Documents);
        string temp = path + ".new"; // replaced in one step, so a power cut cannot leave half a file
        File.WriteAllText(temp, text);
        if (seen == null) File.Move(temp, path);
        else File.Replace(temp, path, null);
        return Stamp();
    }

    public static string SetAside()
    {
        string name = "kanban-data.damaged-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".json";
        File.Move(path, Path.Combine(Program.Documents, name));
        return name;
    }
}

class MainForm : Form
{
    // Internal address, never shown. Boards are stored under it, so it keeps the first name.
    const string Origin = "https://kanban-sync.example/";
    public const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";

    readonly NotifyIcon tray = new NotifyIcon();
    readonly System.Windows.Forms.Timer clock = new System.Windows.Forms.Timer { Interval = Program.TickMs };
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    readonly OneDriveAuth auth = new OneDriveAuth(Path.Combine(Program.Data, "signin.bin"));
    readonly string windowFile = Path.Combine(Program.Data, "window.txt");
    readonly ApiServer api;
    readonly Dictionary<string, TaskCompletionSource<string>> asked = new Dictionary<string, TaskCompletionSource<string>>();
    CoreWebView2Controller view;
    bool mayShow, quitting;
    string noticeCard;

    public MainForm(bool startHidden)
    {
        mayShow = !startHidden;
        Text = "KanbanAh";
        AutoScaleMode = AutoScaleMode.None;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.Manual;
        RestoreWindow();

        var menu = new ContextMenuStrip();
        menu.Items.Add("Open KanbanAh", null, (s, e) => Reveal()).Font = new Font(menu.Font, FontStyle.Bold);
        menu.Items.Add("Sync now", null, (s, e) => Raise("sync"));
        menu.Items.Add(new ToolStripSeparator());
        var auto = new ToolStripMenuItem("Start with Windows");
        auto.Click += (s, e) => { SetAutoStart(!AutoStart); Raise("autostart"); };
        menu.Items.Add(auto);
        menu.Items.Add("Quit", null, (s, e) => Quit());
        menu.Opening += (s, e) => auto.Checked = AutoStart;

        tray.Icon = new Icon(Icon, SystemInformation.SmallIconSize);
        tray.Text = "KanbanAh";
        tray.ContextMenuStrip = menu;
        tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) Reveal(); };
        tray.BalloonTipClicked += (s, e) => { Reveal(); if (noticeCard != null) Raise("openCard", noticeCard); };
        tray.Visible = true;

        // The page's own timers are slowed down while hidden, so ticks come from here.
        clock.Tick += (s, e) => Raise("tick");
        clock.Start();
        SystemEvents.PowerModeChanged += OnPower;
        NetworkChange.NetworkAvailabilityChanged += OnNetwork;

        CreateHandle();
        api = new ApiServer(AskPage);
        Start();
    }

    // ---- Window and tray ----

    public void Post(Action work)
    {
        if (IsHandleCreated && !IsDisposed) BeginInvoke(work);
    }

    protected override void SetVisibleCore(bool value)
    {
        base.SetVisibleCore(value && mayShow);
    }

    public void Reveal()
    {
        mayShow = true;
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        SetForegroundWindow(Handle);
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        SaveWindow();
        if (e.CloseReason == CloseReason.UserClosing && !quitting)
        {
            // The close button hides the window; Quit in the tray menu ends the app.
            e.Cancel = true;
            Hide();
            string told = Path.Combine(Program.Data, "tray-tip-shown");
            if (!File.Exists(told))
            {
                File.WriteAllText(told, "");
                Notify("KanbanAh is still running", "It keeps syncing here. Right-click this icon to quit.", null);
            }
        }
        base.OnFormClosing(e);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        tray.Visible = false;
        clock.Stop();
        api.Stop();
        SystemEvents.PowerModeChanged -= OnPower;
        NetworkChange.NetworkAvailabilityChanged -= OnNetwork;
        if (view != null) view.Close();
        base.OnFormClosed(e);
    }

    public void Quit()
    {
        quitting = true;
        Close();
        Application.ExitThread();
    }

    void Restart()
    {
        string args = "--restart" + (Visible ? "" : " --hidden");
        Process.Start(new ProcessStartInfo(Application.ExecutablePath, args) { UseShellExecute = false });
        Quit();
    }

    void OnPower(object s, PowerModeChangedEventArgs e)
    {
        if (e.Mode == PowerModes.Resume) Post(() => Raise("sync"));
    }

    void OnNetwork(object s, NetworkAvailabilityEventArgs e)
    {
        if (e.IsAvailable) Post(() => Raise("sync"));
    }

    void Notify(string title, string text, string card)
    {
        noticeCard = card;
        tray.ShowBalloonTip(10000, title, text.Length == 0 ? " " : text, ToolTipIcon.None);
    }

    void RestoreWindow()
    {
        var area = Screen.PrimaryScreen.WorkingArea;
        float scale;
        using (var g = Graphics.FromHwnd(IntPtr.Zero)) scale = g.DpiX / 96;
        MinimumSize = new Size((int)(380 * scale), (int)(420 * scale));
        var size = new Size(Math.Min((int)(1280 * scale), area.Width * 9 / 10), Math.Min((int)(820 * scale), area.Height * 9 / 10));
        Bounds = new Rectangle(area.X + (area.Width - size.Width) / 2, area.Y + (area.Height - size.Height) / 2, size.Width, size.Height);
        try
        {
            if (!File.Exists(windowFile)) return;
            var n = Array.ConvertAll(File.ReadAllText(windowFile).Split(','), int.Parse);
            var saved = new Rectangle(n[0], n[1], n[2], n[3]);
            // Ignore a position on a monitor that is no longer there.
            var seen = Rectangle.Intersect(Screen.FromRectangle(saved).WorkingArea, saved);
            if (seen.Width > 100 && seen.Height > 100) Bounds = saved;
            if (n[4] == 1) WindowState = FormWindowState.Maximized;
        }
        catch (Exception e) { Program.Log(e); }
    }

    void SaveWindow()
    {
        var b = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        try { File.WriteAllText(windowFile, string.Join(",", b.X, b.Y, b.Width, b.Height, WindowState == FormWindowState.Maximized ? 1 : 0)); }
        catch (IOException e) { Program.Log(e); }
    }

    static bool AutoStart
    {
        get { using (var k = Registry.CurrentUser.OpenSubKey(RunKey)) return k != null && k.GetValue(Program.Id) != null; }
    }

    public static void SetAutoStart(bool on)
    {
        using (var k = Registry.CurrentUser.CreateSubKey(RunKey))
        {
            if (on) k.SetValue(Program.Id, "\"" + Application.ExecutablePath + "\" --hidden");
            else k.DeleteValue(Program.Id, false);
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        MatchTitleBar();
    }

    void MatchTitleBar()
    {
        using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
        {
            int dark = k != null && Equals(k.GetValue("AppsUseLightTheme"), 0) ? 1 : 0;
            DwmSetWindowAttribute(Handle, 20, ref dark, 4);
            BackColor = dark == 1 ? Color.FromArgb(22, 24, 28) : Color.FromArgb(243, 244, 246);
        }
    }

    protected override void OnResize(EventArgs e) { base.OnResize(e); Fit(); }
    protected override void OnVisibleChanged(EventArgs e) { base.OnVisibleChanged(e); Fit(); }
    protected override void OnActivated(EventArgs e)
    {
        base.OnActivated(e);
        if (view != null && view.IsVisible) view.MoveFocus(CoreWebView2MoveFocusReason.Programmatic);
    }

    void Fit()
    {
        if (view == null) return;
        view.IsVisible = Visible && WindowState != FormWindowState.Minimized;
        if (view.IsVisible) view.Bounds = ClientRectangle;
    }

    protected override void WndProc(ref Message m)
    {
        base.WndProc(ref m);
        if (m.Msg == 0x001A && IsHandleCreated) MatchTitleBar(); // WM_SETTINGCHANGE
        if (m.Msg == 0x0003 && view != null) view.NotifyParentWindowPositionChanged(); // WM_MOVE
        if (m.Msg == 0x02E0) // WM_DPICHANGED: Windows suggests the new size
        {
            var r = (RECT)Marshal.PtrToStructure(m.LParam, typeof(RECT));
            Bounds = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
        }
    }

    // ---- The page ----

    async void Start()
    {
        try
        {
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.Data, "WebView"));
            view = await env.CreateCoreWebView2ControllerAsync(Handle);
            view.DefaultBackgroundColor = BackColor;
            var web = view.CoreWebView2;
            web.Settings.AreDevToolsEnabled = false;
            web.Settings.IsStatusBarEnabled = false;
            web.Settings.AreBrowserAcceleratorKeysEnabled = false;
            web.Settings.AreDefaultScriptDialogsEnabled = false;
            web.SetVirtualHostNameToFolderMapping("kanban-sync.example",
                Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app"), CoreWebView2HostResourceAccessKind.Deny);
            // Only the app's own files may run in this window.
            web.NavigationStarting += (s, e) => { if (!e.Uri.StartsWith(Origin, StringComparison.Ordinal)) e.Cancel = true; };
            web.NewWindowRequested += (s, e) =>
            {
                e.Handled = true;
                Uri u;
                if (Uri.TryCreate(e.Uri, UriKind.Absolute, out u) && u.Scheme == "https" && u.Host == "entra.microsoft.com") OneDriveAuth.Open(e.Uri);
            };
            web.ContextMenuRequested += OnContextMenu;
            web.WebMessageReceived += OnMessage;
            web.ScriptDialogOpening += OnDialog;
            web.ProcessFailed += (s, e) =>
            {
                Program.Log(new Exception("Web process failed: " + e.ProcessFailedKind));
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) Post(Restart);
                else if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) Post(() => view.CoreWebView2.Reload());
            };
            Fit();
            web.Navigate(Origin + "index.html");
        }
        catch (Exception e)
        {
            Program.Log(e);
            MessageBox.Show("KanbanAh could not start its display component (Microsoft Edge WebView2).\n\n" + e.Message, "KanbanAh");
            Quit();
        }
    }

    // The page shows its own menus. What is left is text boxes, which keep only the editing commands.
    static readonly HashSet<string> TextCommands = new HashSet<string> {
        "undo", "redo", "cut", "copy", "paste", "pasteAndMatchStyle", "selectAll", "spellcheckSuggestion", "addToDictionary", "emoji" };

    void OnContextMenu(object s, CoreWebView2ContextMenuRequestedEventArgs e)
    {
        var items = e.MenuItems;
#if TEST
        File.WriteAllText(Path.Combine(Program.Data, "menu-before.txt"), string.Join(",", items.Select(i => i.Name)));
#endif
        bool line = true; // drops lines that would be first, last or doubled
        for (int i = items.Count - 1; i >= 0; i--)
        {
            bool isLine = items[i].Kind == CoreWebView2ContextMenuItemKind.Separator;
            if (isLine ? line : !TextCommands.Contains(items[i].Name)) items.RemoveAt(i);
            else line = isLine;
        }
        if (items.Count > 0 && items[0].Kind == CoreWebView2ContextMenuItemKind.Separator) items.RemoveAt(0);
        if (items.Count == 0) e.Handled = true;
#if TEST
        File.WriteAllText(Path.Combine(Program.Data, "menu-after.txt"), string.Join(",", items.Select(i => i.Name)));
        e.Handled = true; // an open menu would hold up the test
#endif
    }

    void OnDialog(object s, CoreWebView2ScriptDialogOpeningEventArgs e)
    {
        var wait = e.GetDeferral();
        // Showing a window inside this event would block the page component.
        Post(() =>
        {
            using (wait)
            {
                bool ask = e.Kind == CoreWebView2ScriptDialogKind.Confirm;
                if (MessageBox.Show(this, e.Message, "KanbanAh", ask ? MessageBoxButtons.OKCancel : MessageBoxButtons.OK) == DialogResult.OK) e.Accept();
            }
        });
    }

    void Raise(string name, object data = null)
    {
        Send(new Dictionary<string, object> { { "event", name }, { "data", data } });
    }

    void Send(object message)
    {
        if (view == null || view.CoreWebView2 == null) return;
        view.CoreWebView2.PostWebMessageAsJson(json.Serialize(message));
    }

    /// <summary>Passes an assistant's request to the page, which decides what it may do. Called from other threads.</summary>
    async Task<string> AskPage(Dictionary<string, object> request)
    {
        var done = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        string id = Guid.NewGuid().ToString("N");
        request["id"] = id;
        Post(() => { asked[id] = done; Raise("api", request); });
        if (await Task.WhenAny(done.Task, Task.Delay(20000)) == done.Task) return done.Task.Result;
        Post(() => asked.Remove(id));
        throw new TimeoutException("KanbanAh did not answer in time. It may still be starting. Check the board before trying again.");
    }

    object AssistantState()
    {
        return new Dictionary<string, object> { { "on", api.On }, { "connector", Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "KanbanAhConnector.exe") } };
    }

    async void OnMessage(object s, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!e.Source.StartsWith(Origin, StringComparison.Ordinal)) return;
        var reply = new Dictionary<string, object>();
        try
        {
            var m = json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson);
            reply["id"] = m["id"];
            reply["result"] = await Handle_((string)m["method"], m["args"] as Dictionary<string, object> ?? new Dictionary<string, object>());
        }
        catch (SignInNeededException x) { reply["error"] = x.Message; reply["code"] = "signin"; }
        catch (Exception x) { Program.Log(x); reply["error"] = x.Message; }
        try { Send(reply); }
        catch (Exception x) { Program.Log(x); } // the window closed meanwhile
    }

    async Task<object> Handle_(string method, Dictionary<string, object> a)
    {
        Func<string, string> str = k => { object v; return a.TryGetValue(k, out v) ? v as string : null; };
        switch (method)
        {
            case "signIn":
                string name = await auth.SignIn(str("clientId"));
                Reveal();
                return name;
            case "ready": return null;
            case "signOut": auth.SignOut(); return null;
            case "token": return await auth.Token(str("rejected"));
            case "notify": Notify(str("title") ?? "", str("text") ?? "", str("card")); return null;
            case "status":
                string tip = "KanbanAh: " + str("text");
                tray.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip;
                return null;
            case "readData": return await Task.Run(() => DataFile.Read(str("stamp")));
            case "writeData": return await Task.Run(() => DataFile.Write(str("text"), str("stamp")));
            case "setAsideData": return DataFile.SetAside();
            case "openData":
                Directory.CreateDirectory(Program.Documents);
                Process.Start("explorer.exe", "\"" + Program.Documents + "\"");
                return null;
            case "getAutoStart": return AutoStart;
            case "getAssistants": return AssistantState();
            case "setAssistants": api.On = (bool)a["on"]; return AssistantState();
            case "apiReply":
                TaskCompletionSource<string> waiting;
                if (asked.TryGetValue(str("id") ?? "", out waiting)) { asked.Remove(str("id")); waiting.TrySetResult(str("reply")); }
                return null;
            case "setAutoStart": SetAutoStart((bool)a["on"]); return AutoStart;
        }
        throw new InvalidOperationException("Unknown request: " + method);
    }

#pragma warning disable 0649 // filled in by Windows
    struct RECT { public int Left, Top, Right, Bottom; }
#pragma warning restore 0649
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr w);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr w, int attr, ref int value, int size);
}
