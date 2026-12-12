using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace MemeFryer.Desktop;

internal enum DestinationState
{
    Absent,

    Present,
}

internal readonly record struct DestinationSnapshot(
    DestinationState State,
    ulong FileId,
    long Length,
    long LastWriteUtcTicks)
{
    internal bool SameAs(DestinationSnapshot current) =>
        State == current.State &&
        Length == current.Length &&
        LastWriteUtcTicks == current.LastWriteUtcTicks &&
        (FileId == 0 || current.FileId == 0 || FileId == current.FileId);
}

internal static class AtomicSave
{
    internal delegate Task WriteBytes(Stream stream, byte[] bytes);

    internal const string TempPrefix = ".bytefry-";

    internal const string TempSuffix = ".tmp";

    internal static DestinationSnapshot Observe(string path)
    {
        var full = Path.GetFullPath(path);

        var info = new FileInfo(full);
        if (!info.Exists)
            return new DestinationSnapshot(DestinationState.Absent, 0, 0, 0);

        return new DestinationSnapshot(
            DestinationState.Present,
            FileIdOf(full),
            info.Length,
            info.LastWriteTimeUtc.Ticks);
    }

    internal static async Task<string> SaveAsync(
        string path,
        byte[] bytes,
        DestinationSnapshot expected,
        WriteBytes? write = null,
        Action<string>? staged = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(bytes);

        var destination = Path.GetFullPath(path);
        var directory = Path.GetDirectoryName(destination);
        if (string.IsNullOrEmpty(directory))
            throw new ArgumentException($"path has no directory: {path}", nameof(path));

        if (Directory.Exists(destination))
            throw new IOException($"a folder already exists at {destination}");

        Directory.CreateDirectory(directory);

        var (temp, stream) = CreateTemp(directory);
        staged?.Invoke(temp);

        try
        {
            await using (stream)
            {
                if (write is null)
                    await stream.WriteAsync(bytes, cancellationToken).ConfigureAwait(false);
                else
                    await write(stream, bytes).ConfigureAwait(false);

                await stream.FlushAsync(cancellationToken).ConfigureAwait(false);

                stream.Flush(flushToDisk: true);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            DeleteTemp(temp);
            throw new IOException(
                $"{destination} was not changed: its new bytes could not be written ({ex.Message})", ex);
        }
        catch
        {
            DeleteTemp(temp);
            throw;
        }

        try
        {
            Commit(temp, destination, expected);
            return destination;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            DeleteTemp(temp);
            throw new IOException(
                $"{destination} was not changed: {ex.Message}", ex);
        }
        catch
        {
            DeleteTemp(temp);
            throw;
        }
    }

    private static (string Path, FileStream Stream) CreateTemp(string directory)
    {
        for (var attempt = 0; attempt < 8; attempt++)
        {
            var candidate = Path.Combine(directory, TempPrefix + Guid.NewGuid().ToString("N") + TempSuffix);
            try
            {
                return (candidate, new FileInfo(candidate).Create(
                    FileMode.CreateNew,
                    FileSystemRights.FullControl,
                    FileShare.None,
                    bufferSize: 64 * 1024,
                    FileOptions.Asynchronous,
                    OwnerOnlySecurity()));
            }
            catch (IOException) when (File.Exists(candidate))
            {
            }
        }

        throw new IOException($"could not create a temporary file in {directory}");
    }

    private static FileSecurity OwnerOnlySecurity()
    {
        var security = new FileSecurity();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);

        const FileSystemRights full = FileSystemRights.FullControl;
        security.AddAccessRule(new FileSystemAccessRule(
            WindowsIdentity.GetCurrent().User
                ?? throw new InvalidOperationException("the current user has no security identifier"),
            full,
            AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(
            new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
            full,
            AccessControlType.Allow));

        return security;
    }

    private static void RestoreInheritance(string destination)
    {
        try
        {
            var security = new FileSecurity();
            security.SetAccessRuleProtection(isProtected: false, preserveInheritance: false);
            new FileInfo(destination).SetAccessControl(security);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            Trace.WriteLine($"[meme-fryer] could not restore inherited permissions on {destination}: {ex.Message}");
        }
    }

    private static void Commit(string temp, string destination, DestinationSnapshot expected)
    {
        if (expected.State == DestinationState.Absent)
        {
            if (File.Exists(destination))
            {
                throw new IOException(
                    $"a file appeared at {destination} after the name was chosen; it was not replaced");
            }

            File.Move(temp, destination);
            RestoreInheritance(destination);
            return;
        }

        var current = Observe(destination);

        if (current.State == DestinationState.Absent)
        {
            File.Move(temp, destination);
            RestoreInheritance(destination);
            return;
        }

        if (!current.SameAs(expected))
        {
            throw new IOException(
                $"the file at {destination} changed after it was confirmed for replacement; it was not replaced");
        }

        try
        {
            File.Replace(temp, destination, destinationBackupFileName: null, ignoreMetadataErrors: false);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            throw new IOException($"it could not be replaced ({ex.Message})", ex);
        }
    }

    private static void DeleteTemp(string temp)
    {
        try
        {
            if (File.Exists(temp)) File.Delete(temp);
        }
        catch (IOException)
        {
        }
        catch (UnauthorizedAccessException)
        {
        }
    }

    private static ulong FileIdOf(string path)
    {
        try
        {
            using var handle = File.OpenHandle(
                path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

            if (!GetFileInformationByHandle(handle, out var information))
                return 0;

            return ((ulong)information.FileIndexHigh << 32) | information.FileIndexLow;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return 0;
        }
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandle(
        SafeFileHandle handle,
        out ByHandleFileInformation information);

    [StructLayout(LayoutKind.Sequential)]
    private struct ByHandleFileInformation
    {
        internal uint FileAttributes;
        internal uint CreationTimeLow;
        internal uint CreationTimeHigh;
        internal uint LastAccessTimeLow;
        internal uint LastAccessTimeHigh;
        internal uint LastWriteTimeLow;
        internal uint LastWriteTimeHigh;
        internal uint VolumeSerialNumber;
        internal uint FileSizeHigh;
        internal uint FileSizeLow;
        internal uint NumberOfLinks;
        internal uint FileIndexHigh;
        internal uint FileIndexLow;
    }
}
