// KanbanAhConnector.exe: lets Claude, Codex and scripts use the running KanbanAh.
//   no arguments          an MCP server on standard input and output
//   <tool> [json | -]     one request, for scripts; "-" reads the JSON from standard input
// It holds no data and has no access of its own: KanbanAh decides what each request may do.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;

[assembly: System.Reflection.AssemblyTitle("KanbanAh connector")]
[assembly: System.Reflection.AssemblyProduct("KanbanAh")]
[assembly: System.Reflection.AssemblyCompany("bbbq0")]
[assembly: System.Reflection.AssemblyVersion("1.3.1.0")]

static class Connector
{
    static readonly string[] Versions = { "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05" };
    static readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    static readonly UTF8Encoding utf8 = new UTF8Encoding(false);
    static Dictionary<string, object> about;
    static string client = "";

    static int Main(string[] args)
    {
        var input = new StreamReader(Console.OpenStandardInput(), utf8);
        var output = new StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true, NewLine = "\n" };
        try { about = Parse(File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"app\js\tools.json"))); }
        catch (Exception e) { Console.Error.WriteLine("KanbanAh is not installed correctly: " + e.Message); return 2; }

        if (args.Length > 0) return RunOnce(args, input, output);
        for (string line; (line = input.ReadLine()) != null;)
        {
            if (line.Trim().Length == 0) continue;
            var reply = Reply(line);
            if (reply != null) output.WriteLine(json.Serialize(reply));
        }
        return 0;
    }

    static int RunOnce(string[] args, TextReader input, TextWriter output)
    {
        if (args[0].StartsWith("-") || args[0] == "/?" || args[0] == "help")
        {
            output.WriteLine("Usage: KanbanAhConnector <tool> [json | -]\n");
            foreach (Dictionary<string, object> t in Tools) output.WriteLine("  " + t["name"] + "\n      " + t["description"]);
            return 0;
        }
        client = "A script";
        Dictionary<string, object> given;
        try { given = args.Length < 2 ? new Dictionary<string, object>() : Parse(args[1] == "-" ? input.ReadToEnd() : args[1]); }
        catch (Exception e) { Console.Error.WriteLine("The arguments are not a JSON object: " + e.Message); return 2; }
        bool error;
        string text = Ask(args[0], given, out error);
        (error ? Console.Error : output).WriteLine(text);
        return error ? 1 : 0;
    }

    static IEnumerable Tools { get { return (IEnumerable)about["tools"]; } }

    static Dictionary<string, object> Parse(string text)
    {
        var o = json.DeserializeObject(text) as Dictionary<string, object>;
        if (o == null) throw new FormatException("not an object");
        return o;
    }

    static object Get(Dictionary<string, object> o, string key)
    {
        object v;
        return o != null && o.TryGetValue(key, out v) ? v : null;
    }

    static Dictionary<string, object> Map(params object[] pairs)
    {
        var o = new Dictionary<string, object>();
        for (int i = 0; i < pairs.Length; i += 2) o[(string)pairs[i]] = pairs[i + 1];
        return o;
    }

    static Dictionary<string, object> Problem(object id, int code, string message)
    {
        return Map("jsonrpc", "2.0", "id", id, "error", Map("code", code, "message", message));
    }

    /// <summary>The answer to one MCP message, or null if it needs none.</summary>
    static Dictionary<string, object> Reply(string line)
    {
        Dictionary<string, object> m;
        try { m = Parse(line); }
        catch (Exception) { return Problem(null, -32700, "Not a JSON-RPC message."); }
        object id = Get(m, "id");
        string method = Get(m, "method") as string;
        if (id == null) return null; // a notification
        if (method == null) return Problem(id, -32600, "The message has no method.");
        var given = Get(m, "params") as Dictionary<string, object>;
        object result;
        switch (method)
        {
            case "initialize":
                string wanted = Get(given, "protocolVersion") as string;
                client = Get(Get(given, "clientInfo") as Dictionary<string, object>, "name") as string ?? "";
                result = Map("protocolVersion", Versions.Contains(wanted) ? wanted : Versions[0],
                    "capabilities", Map("tools", Map()),
                    "serverInfo", Map("name", "kanbanah", "title", "KanbanAh", "version", typeof(Connector).Assembly.GetName().Version.ToString(3)),
                    "instructions", about["instructions"]);
                break;
            case "ping": result = Map(); break;
            case "tools/list": result = Map("tools", Tools); break;
            case "tools/call":
                string tool = Get(given, "name") as string;
                if (!Tools.Cast<Dictionary<string, object>>().Any(t => (string)t["name"] == tool)) return Problem(id, -32602, "Unknown tool: " + tool);
                bool error;
                string text = Ask(tool, Get(given, "arguments") as Dictionary<string, object> ?? Map(), out error);
                result = Map("content", new object[] { Map("type", "text", "text", text) }, "isError", error);
                break;
            default: return Problem(id, -32601, "Unknown method: " + method);
        }
        return Map("jsonrpc", "2.0", "id", id, "result", result);
    }

    static string Ask(string tool, Dictionary<string, object> args, out bool error)
    {
        error = true;
        try
        {
            using (var pipe = ApiPipe.Connect())
            {
                var bytes = utf8.GetBytes(json.Serialize(Map("tool", tool, "args", args, "client", client)) + "\n");
                pipe.Write(bytes, 0, bytes.Length);
                string line = new StreamReader(pipe, utf8).ReadLine();
                if (line == null) return "KanbanAh closed before answering. Check the board before trying again.";
                var reply = Parse(line);
                error = Equals(Get(reply, "error"), true);
                return Get(reply, "text") as string ?? "";
            }
        }
        catch (TimeoutException)
        {
            return "KanbanAh is not running, or access is turned off. Ask the user to open KanbanAh and check Settings > Claude and GPT.";
        }
        catch (Exception e) { return "Could not reach KanbanAh: " + e.Message; }
    }
}
