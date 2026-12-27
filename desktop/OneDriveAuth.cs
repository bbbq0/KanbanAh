// Microsoft sign-in for the Windows app: authorization code + PKCE through the
// user's own browser, answered on a loopback address (RFC 8252).
//
// Desktop sign-ins last 90 days and every use issues a fresh one, so an app that
// syncs regularly stays signed in. The sign-in is encrypted for this Windows user.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

class SignInNeededException : Exception
{
    public SignInNeededException() : base("Please sign in to OneDrive again.") { }
}

class OneDriveAuth
{
#if TEST
    static readonly string Authority = Environment.GetEnvironmentVariable("KANBAN_TEST_AUTHORITY");
#else
    const string Authority = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
#endif
    const string Scope = "openid profile offline_access Files.ReadWrite.AppFolder Tasks.ReadWrite";
    static readonly byte[] Purpose = Encoding.UTF8.GetBytes("KanbanAh.OneDrive.1");
    static readonly HttpClient http = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };

    class Saved { public string ClientId { get; set; } public string Refresh { get; set; } }

    readonly string file;
    readonly SemaphoreSlim gate = new SemaphoreSlim(1, 1);
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    CancellationTokenSource pending;
    Saved saved;
    string access;
    DateTime expires;

    public OneDriveAuth(string path)
    {
        file = path;
        try
        {
            if (File.Exists(file))
                saved = json.Deserialize<Saved>(Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(file), Purpose, DataProtectionScope.CurrentUser)));
        }
        catch (Exception e) { Program.Log(e); } // unreadable: ask to sign in again
    }

    /// <summary>A valid access token, renewed when needed. rejected: one OneDrive just refused.</summary>
    public async Task<string> Token(string rejected)
    {
        await gate.WaitAsync();
        try
        {
            if (saved == null) throw new SignInNeededException();
            if (access != null && access != rejected && DateTime.UtcNow < expires) return access;
            await Request(saved.ClientId, new Dictionary<string, string> { { "grant_type", "refresh_token" }, { "refresh_token", saved.Refresh } });
            return access;
        }
        finally { gate.Release(); }
    }

    public void SignOut()
    {
        if (pending != null) pending.Cancel();
        saved = null;
        access = null;
        File.Delete(file);
    }

    public async Task<string> SignIn(string clientId)
    {
        Guid id;
        if (!Guid.TryParse(clientId, out id)) throw new ArgumentException("That is not a valid client ID.");
        if (pending != null) pending.Cancel(); // an earlier attempt left open in the browser
        var cancel = pending = new CancellationTokenSource(TimeSpan.FromMinutes(10));
        string verifier = Random(), state = Random(), challenge;
        using (var sha = SHA256.Create()) challenge = Base64Url(sha.ComputeHash(Encoding.ASCII.GetBytes(verifier)));

        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        try
        {
            string redirect = "http://localhost:" + ((IPEndPoint)listener.LocalEndpoint).Port;
            Open(Authority + "/authorize?" + Encode(new Dictionary<string, string> {
                { "client_id", clientId }, { "response_type", "code" }, { "redirect_uri", redirect }, { "scope", Scope },
                { "state", state }, { "code_challenge", challenge }, { "code_challenge_method", "S256" }, { "prompt", "select_account" } }));

            string code = await WaitForCode(listener, state, cancel.Token);
            await gate.WaitAsync();
            try
            {
                return await Request(clientId, new Dictionary<string, string> {
                    { "grant_type", "authorization_code" }, { "code", code }, { "redirect_uri", redirect }, { "code_verifier", verifier } });
            }
            finally { gate.Release(); }
        }
        finally { listener.Stop(); }
    }

    /// <summary>Redeems a code or refresh token and stores the renewed sign-in. Returns the account name.</summary>
    async Task<string> Request(string clientId, Dictionary<string, string> form)
    {
        form["client_id"] = clientId;
        form["scope"] = Scope;
        using (var res = await Post(form))
        {
            string text = await res.Content.ReadAsStringAsync();
            Dictionary<string, object> body;
            try { body = json.Deserialize<Dictionary<string, object>>(text) ?? new Dictionary<string, object>(); }
            catch (ArgumentException) { body = new Dictionary<string, object>(); }
            Func<string, string> get = k => { object v; return body.TryGetValue(k, out v) ? Convert.ToString(v) : null; };
            if (!res.IsSuccessStatusCode || get("access_token") == null)
            {
                string error = get("error");
                if (form["grant_type"] == "refresh_token" && (error == "invalid_grant" || error == "interaction_required"))
                {
                    SignOut();
                    throw new SignInNeededException();
                }
                // Anything else, such as an outage, must not lose the sign-in.
                throw new Exception((get("error_description") ?? "Microsoft sign-in failed (" + (int)res.StatusCode + ").").Split('\r', '\n')[0]);
            }
            access = get("access_token");
            expires = DateTime.UtcNow.AddSeconds(Convert.ToInt32(body["expires_in"]) - 120);
            Save(new Saved { ClientId = clientId, Refresh = get("refresh_token") ?? form["refresh_token"] });
            return AccountName(get("id_token"));
        }
    }

    static async Task<HttpResponseMessage> Post(Dictionary<string, string> form)
    {
        try { return await http.PostAsync(Authority + "/token", new FormUrlEncodedContent(form)); }
        catch (HttpRequestException e)
        {
            // The outer message only says that sending failed; the innermost one says why.
            throw new Exception("Could not reach Microsoft's sign-in server. " + e.GetBaseException().Message, e);
        }
    }

    void Save(Saved s)
    {
        saved = s;
        byte[] data = ProtectedData.Protect(Encoding.UTF8.GetBytes(json.Serialize(s)), Purpose, DataProtectionScope.CurrentUser);
        // Replace in one step, so a power cut cannot leave half a file.
        string temp = file + ".new";
        File.WriteAllBytes(temp, data);
        if (File.Exists(file)) File.Replace(temp, file, null);
        else File.Move(temp, file);
    }

    string AccountName(string idToken)
    {
        if (idToken == null) return "Microsoft account";
        string p = idToken.Split('.')[1].Replace('-', '+').Replace('_', '/');
        p = p.PadRight((p.Length + 3) / 4 * 4, '=');
        var claims = json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(Convert.FromBase64String(p)));
        object name;
        return claims.TryGetValue("preferred_username", out name) || claims.TryGetValue("name", out name) ? Convert.ToString(name) : "Microsoft account";
    }

    static async Task<string> WaitForCode(TcpListener listener, string state, CancellationToken cancel)
    {
        var done = new TaskCompletionSource<string>();
        using (cancel.Register(() => { done.TrySetException(new Exception("Sign-in was not finished.")); listener.Stop(); }))
        {
            Accept(listener, state, done);
            return await done.Task;
        }
    }

    static async void Accept(TcpListener listener, string state, TaskCompletionSource<string> done)
    {
        try
        {
            // Browsers open spare connections, so each one is answered independently.
            while (!done.Task.IsCompleted) Answer(await listener.AcceptTcpClientAsync(), state, done);
        }
        catch (ObjectDisposedException) { }
        catch (SocketException) { }
        catch (InvalidOperationException) { }
    }

    static async void Answer(TcpClient client, string state, TaskCompletionSource<string> done)
    {
        try
        {
            using (client)
            using (var stream = client.GetStream())
            {
                var line = await new StreamReader(stream, Encoding.ASCII, false, 8192, true).ReadLineAsync();
                var parts = (line ?? "").Split(' ');
                if (parts.Length < 2) return;
                var q = System.Web.HttpUtility.ParseQueryString(parts[1].Contains("?") ? parts[1].Substring(parts[1].IndexOf('?')) : "");
                bool ours = q["state"] == state && (q["code"] != null || q["error"] != null);
                string text = !ours ? "Nothing here." : q["code"] != null ? "Signed in. You can close this tab and return to KanbanAh." : "Sign-in was cancelled. You can close this tab.";
                byte[] page = Encoding.UTF8.GetBytes("<!DOCTYPE html><meta charset=utf-8><title>KanbanAh</title><body style=\"font:18px 'Segoe UI';margin:15vh auto;max-width:28em;text-align:center\">" + text);
                byte[] head = Encoding.ASCII.GetBytes("HTTP/1.1 " + (ours ? "200 OK" : "404 Not Found") + "\r\nContent-Type: text/html\r\nContent-Length: " + page.Length + "\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n");
                await stream.WriteAsync(head, 0, head.Length);
                await stream.WriteAsync(page, 0, page.Length);
                await stream.FlushAsync();
                client.Client.Shutdown(SocketShutdown.Send);
                if (!ours) return;
                if (q["code"] != null) done.TrySetResult(q["code"]);
                else done.TrySetException(new Exception(q["error"] == "access_denied" ? "Sign-in was cancelled." : q["error_description"] ?? q["error"]));
            }
        }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
        catch (SocketException) { }
    }

    public static void Open(string url)
    {
#if TEST
        File.WriteAllText(Path.Combine(Program.Data, "browser-url.txt"), url);
#else
        Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
#endif
    }

    static string Encode(Dictionary<string, string> q)
    {
        var parts = new List<string>();
        foreach (var kv in q) parts.Add(kv.Key + "=" + Uri.EscapeDataString(kv.Value));
        return string.Join("&", parts);
    }

    static string Random()
    {
        var b = new byte[32];
        using (var r = RandomNumberGenerator.Create()) r.GetBytes(b);
        return Base64Url(b);
    }

    static string Base64Url(byte[] b)
    {
        return Convert.ToBase64String(b).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }
}
