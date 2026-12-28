// The channel between KanbanAh and its connector: a named pipe that only this Windows
// account can open, and only on this PC. One line of JSON each way, then it closes.
//   request {"tool": "...", "args": {...}, "client": "..."}   answer {"text": "...", "error": true|false}
using System;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;

static class ApiPipe
{
#if TEST
    static readonly string Id = Environment.GetEnvironmentVariable("KANBAN_TEST_ID") ?? "KanbanAhTest";
#else
    const string Id = "KanbanAh";
#endif
    static readonly SecurityIdentifier User = WindowsIdentity.GetCurrent().User;
    static readonly string Name = Id + ".Api." + User.Value;

    public static NamedPipeServerStream Listen()
    {
        var access = new PipeSecurity();
        access.SetOwner(User);
        access.AddAccessRule(new PipeAccessRule(User, PipeAccessRights.FullControl, AccessControlType.Allow));
        access.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
        return new NamedPipeServerStream(Name, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 0, 0, access);
    }

    /// <summary>Throws TimeoutException if KanbanAh is not running or access is off.</summary>
    public static NamedPipeClientStream Connect()
    {
        var pipe = new NamedPipeClientStream(".", Name, PipeDirection.InOut);
        try
        {
            pipe.Connect(2000);
            // Another account could have taken the name first.
            if (!User.Equals(pipe.GetAccessControl().GetOwner(typeof(SecurityIdentifier)))) throw new UnauthorizedAccessException("The channel belongs to another Windows account.");
            return pipe;
        }
        catch { pipe.Dispose(); throw; }
    }
}
