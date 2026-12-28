// Answers the connector while the user allows assistants on this PC. Off by default.
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

class ApiServer
{
    static readonly string flag = Path.Combine(Program.Data, "assistants-on");
    readonly Func<Dictionary<string, object>, Task<string>> answer;
    CancellationTokenSource running;

    public ApiServer(Func<Dictionary<string, object>, Task<string>> answer)
    {
        this.answer = answer;
        if (On) Start();
    }

    public bool On
    {
        get { return File.Exists(flag); }
        set
        {
            if (value) { File.WriteAllText(flag, ""); Start(); }
            else { File.Delete(flag); Stop(); }
        }
    }

    void Start()
    {
        if (running != null) return;
        running = new CancellationTokenSource();
        var stop = running.Token;
        Task.Run(() => Listen(stop));
    }

    public void Stop()
    {
        if (running == null) return;
        running.Cancel();
        running = null;
    }

    async Task Listen(CancellationToken stop)
    {
        while (!stop.IsCancellationRequested)
        {
            NamedPipeServerStream pipe = null;
            try
            {
                pipe = ApiPipe.Listen();
                await pipe.WaitForConnectionAsync(stop);
                var ignored = Serve(pipe, stop);
                pipe = null;
            }
            catch (OperationCanceledException) { }
            catch (Exception e)
            {
                if (stop.IsCancellationRequested) return;
                Program.Log(e);
                Thread.Sleep(5000);
            }
            finally { if (pipe != null) pipe.Dispose(); }
        }
    }

    async Task Serve(NamedPipeServerStream pipe, CancellationToken stop)
    {
        try
        {
            using (pipe)
            {
                var read = new StreamReader(pipe, new UTF8Encoding(false)).ReadLineAsync();
                if (await Task.WhenAny(read, Task.Delay(10000)) != read || read.Result == null) return;
                var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                string reply;
                try
                {
                    if (stop.IsCancellationRequested) return; // switched off meanwhile
                    reply = await answer(json.Deserialize<Dictionary<string, object>>(read.Result));
                }
                catch (Exception e) { reply = json.Serialize(new Dictionary<string, object> { { "text", e.Message }, { "error", true } }); }
                var bytes = new UTF8Encoding(false).GetBytes(reply + "\n");
                await pipe.WriteAsync(bytes, 0, bytes.Length);
                pipe.WaitForPipeDrain();
            }
        }
        catch (IOException) { } // the caller left
        catch (ObjectDisposedException) { }
        catch (Exception e) { Program.Log(e); }
    }
}
