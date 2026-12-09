using System.Buffers.Binary;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace MemeFryer.Desktop;

/// <summary>
/// Host half of the bridge: one request in (<c>{id, command, args}</c>), one reply out
/// (<c>{id, ok, result|error}</c>). Every file the app reads or writes passes a dialog unless the
/// app names an explicit path, which is what the app's own self-test and batch export use.
/// </summary>
internal sealed class Bridge
{
    private const long MaxOpenFileBytes = 64L * 1024 * 1024;

    private const string DefaultOpenFilter =
        "Images (*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp;*.avif)|" +
        "*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp;*.avif|All files (*.*)|*.*";

    private readonly IWin32Window _owner;
    private readonly string _appDir;
    private readonly string _userDataDir;
    private readonly bool _dev;
    private readonly Func<string> _browserVersion;
    private readonly Func<string, bool> _confirmReplace;
    private string? _sourcePath;

    internal Bridge(
        IWin32Window owner,
        string appDir,
        string userDataDir,
        bool dev,
        Func<string> browserVersion,
        Func<string, bool>? confirmReplace = null)
    {
        _owner = owner;
        _appDir = appDir;
        _userDataDir = userDataDir;
        _dev = dev;
        _browserVersion = browserVersion;
        _confirmReplace = confirmReplace ?? (path => AskToReplace(owner, path));
    }

    /// <summary>
    /// The replacement confirmation. It is asked here, after the destination has been read, rather than
    /// left to the Save dialog's own prompt: the dialog asks before this code has seen the file, so its
    /// yes could not be tied to the file that is actually there. Default is no — a dismissed dialog
    /// must not replace anything.
    /// </summary>
    private static bool AskToReplace(IWin32Window owner, string path) =>
        MessageBox.Show(
            owner,
            $"A file already exists at:\n\n{path}\n\nReplace it?",
            "Bytefry — replace file",
            MessageBoxButtons.YesNo,
            MessageBoxIcon.Warning,
            MessageBoxDefaultButton.Button2) == DialogResult.Yes;

    /// <summary>Returns the reply JSON, or null when the message is not a bridge request.</summary>
    internal async Task<string?> HandleAsync(string json)
    {
        JsonObject? message;
        try
        {
            message = JsonNode.Parse(json) as JsonObject;
        }
        catch (JsonException)
        {
            return null;
        }

        if (message is null) return null;
        if (message["id"] is not JsonValue idValue || !idValue.TryGetValue<double>(out var id)) return null;

        var command = ArgString(message, "command") ?? string.Empty;
        var args = message["args"] as JsonObject ?? new JsonObject();

        try
        {
            var result = await ExecuteAsync(command, args).ConfigureAwait(true);
            return new JsonObject
            {
                ["id"] = id,
                ["ok"] = true,
                ["result"] = result?.DeepClone(),
            }.ToJsonString();
        }
        catch (Exception ex)
        {
            return new JsonObject
            {
                ["id"] = id,
                ["ok"] = false,
                ["error"] = $"{ex.GetType().Name}: {ex.Message}",
            }.ToJsonString();
        }
    }

    private async Task<JsonNode?> ExecuteAsync(string command, JsonObject args) => command switch
    {
        "hostInfo" => HostInfo(),
        "openImage" => await OpenImageAsync(args).ConfigureAwait(true),
        "saveImage" => await SaveImageAsync(args).ConfigureAwait(true),
        "copyImage" => await CopyImageAsync(args).ConfigureAwait(true),
        "clearSource" => ClearSource(),
        _ => throw new InvalidOperationException($"unknown command '{command}'"),
    };

    private JsonNode HostInfo() => new JsonObject
    {
        ["host"] = "meme-fryer-desktop",
        ["platform"] = "win32",
        ["arch"] = RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant(),
        ["bridge"] = 1,
        ["hostVersion"] = typeof(Bridge).Assembly.GetName().Version?.ToString(3) ?? "0.0.0",
        ["browserVersion"] = _browserVersion(),
        ["framework"] = RuntimeInformation.FrameworkDescription,
        ["os"] = RuntimeInformation.OSDescription,
        ["dev"] = _dev,
        ["appDir"] = _appDir,
        ["userDataDir"] = _userDataDir,
        ["origin"] = $"https://{AppPaths.VirtualHost}",
    };

    private JsonNode ClearSource()
    {
        _sourcePath = null;
        return new JsonObject { ["ok"] = true };
    }

    private async Task<JsonNode?> OpenImageAsync(JsonObject args)
    {
        using var dialog = new OpenFileDialog
        {
            Title = ArgString(args, "title") ?? "Open image",
            Filter = ArgString(args, "filter") ?? DefaultOpenFilter,
            CheckFileExists = true,
            Multiselect = false,
            RestoreDirectory = true,
        };

        if (dialog.ShowDialog(_owner) != DialogResult.OK) return null;

        var path = dialog.FileName;
        if (new FileInfo(path).Length > MaxOpenFileBytes)
            throw new InvalidOperationException(
                $"image exceeds the {MaxOpenFileBytes} byte open limit: {path}");
        var bytes = await ReadCappedAsync(path).ConfigureAwait(true);
        _sourcePath = path;
        var mime = MimeFromPath(path);

        return new JsonObject
        {
            ["name"] = Path.GetFileName(path),
            ["path"] = path,
            ["mime"] = mime,
            ["size"] = bytes.LongLength,
            ["lastModified"] = new DateTimeOffset(File.GetLastWriteTimeUtc(path)).ToUnixTimeMilliseconds(),
            ["dataUrl"] = $"data:{mime};base64,{Convert.ToBase64String(bytes)}",
        };
    }

    private async Task<JsonNode?> SaveImageAsync(JsonObject args)
    {
        var (bytes, detectedMime) = DecodePayload(args);
        var mime = ArgString(args, "mime") ?? detectedMime ?? "application/octet-stream";

        var target = ArgString(args, "path");
        var fromDialog = string.IsNullOrWhiteSpace(target);
        if (fromDialog)
        {
            var suggested = SanitizeFileName(ArgString(args, "suggestedName") ?? DefaultFileName(mime));
            using var dialog = new SaveFileDialog
            {
                Title = ArgString(args, "title") ?? "Export image",
                FileName = suggested,
                DefaultExt = ExtensionFor(mime),
                AddExtension = true,
                Filter = SaveFilter(mime, ArgString(args, "filter")),
                OverwritePrompt = false,
                RestoreDirectory = true,
            };

            if (dialog.ShowDialog(_owner) != DialogResult.OK) return null;
            target = dialog.FileName;
        }

        return await SaveToAsync(target!, fromDialog, bytes, mime).ConfigureAwait(true);
    }

    /// <summary>
    /// The save a chosen path goes through. Split out so the confirmation and the identity re-check can
    /// be exercised without a dialog or a window: <paramref name="fromDialog"/> is true only for a path
    /// the user picked, which is the only case where a replacement needs asking about.
    /// </summary>
    /// <param name="write">Test seam for the byte-writing step, so a test can change the destination
    /// while the save is running; production passes null.</param>
    internal async Task<JsonNode?> SaveToAsync(
        string target,
        bool fromDialog,
        byte[] bytes,
        string mime,
        AtomicSave.WriteBytes? write = null)
    {
        var full = WithMimeExtension(Path.GetFullPath(target), mime);

        var expected = AtomicSave.Observe(full);

        if (fromDialog && expected.State == DestinationState.Present && !_confirmReplace(full))
            return null;

        var toWrite = await TryAttachSourceMetadataAsync(bytes, mime).ConfigureAwait(true);

        await AtomicSave.SaveAsync(full, toWrite, expected, write).ConfigureAwait(true);

        return new JsonObject
        {
            ["path"] = full,
            ["size"] = toWrite.LongLength,
            ["mime"] = mime,
        };
    }

    private async Task<JsonNode> CopyImageAsync(JsonObject args)
    {
        var (bytes, _) = DecodePayload(args);

        using var stream = new MemoryStream(bytes, writable: false);
        using var image = Image.FromStream(stream, useEmbeddedColorManagement: false, validateImageData: true);

        for (var attempt = 1; ; attempt++)
        {
            try
            {
                Clipboard.SetImage(image);
                break;
            }
            catch (ExternalException) when (attempt < 5)
            {
                await Task.Delay(60).ConfigureAwait(true);
            }
        }

        return new JsonObject
        {
            ["ok"] = true,
            ["width"] = image.Width,
            ["height"] = image.Height,
        };
    }

    private static (byte[] Bytes, string? Mime) DecodePayload(JsonObject args)
    {
        var dataUrl = ArgString(args, "dataUrl");
        if (!string.IsNullOrEmpty(dataUrl))
            return DecodeDataUrl(dataUrl);

        var base64 = ArgString(args, "base64");
        if (!string.IsNullOrEmpty(base64))
        {
            var cleaned = CleanBase64(base64);
            return (Convert.FromBase64String(cleaned), null);
        }

        throw new ArgumentException("expected dataUrl or base64");
    }

    private static (byte[] Bytes, string? Mime) DecodeDataUrl(string dataUrl)
    {
        if (!dataUrl.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
        {
            return (Convert.FromBase64String(CleanBase64(dataUrl)), null);
        }

        var comma = dataUrl.IndexOf(',');
        if (comma < 0) throw new FormatException("malformed data URL: no comma");

        var header = dataUrl[5..comma];
        var payload = dataUrl[(comma + 1)..].Trim();

        string? mime = null;
        var isBase64 = false;
        foreach (var part in header.Split(';', StringSplitOptions.RemoveEmptyEntries))
        {
            if (part.Equals("base64", StringComparison.OrdinalIgnoreCase)) isBase64 = true;
            else if (part.Contains('/')) mime = part;
        }

        if (!isBase64)
        {
            var decoded = Uri.UnescapeDataString(payload);
            return (Encoding.UTF8.GetBytes(decoded), mime);
        }

        return (Convert.FromBase64String(CleanBase64(payload)), mime);
    }

    private static string CleanBase64(string value)
    {
        var builder = new StringBuilder(value.Length);
        foreach (var ch in value)
        {
            if (char.IsWhiteSpace(ch)) continue;
            builder.Append(ch);
        }

        return builder.ToString();
    }

    private static string? ArgString(JsonObject? args, string name)
    {
        if (args?[name] is JsonValue value && value.TryGetValue<string>(out var text))
            return text;
        return null;
    }

    private static string SanitizeFileName(string name)
    {
        var cleaned = new string(name
            .Where(ch => Array.IndexOf(Path.GetInvalidFileNameChars(), ch) < 0 && ch != '\\' && ch != '/')
            .ToArray()).Trim();

        return string.IsNullOrEmpty(cleaned) ? "image.png" : cleaned;
    }

    private static string DefaultFileName(string mime) => "export" + ExtensionFor(mime);

    private static string ExtensionFor(string mime) => mime.ToLowerInvariant() switch
    {
        "image/png" => ".png",
        "image/jpeg" or "image/jpg" => ".jpg",
        "image/webp" => ".webp",
        "image/gif" => ".gif",
        "image/bmp" => ".bmp",
        "image/avif" => ".avif",
        "image/svg+xml" => ".svg",
        "image/tiff" => ".tiff",
        "application/json" => ".json",
        "text/plain" => ".txt",
        _ => ".png",
    };

    private static string SaveFilter(string mime, string? overrideFilter)
    {
        if (!string.IsNullOrWhiteSpace(overrideFilter)) return overrideFilter;

        var extension = ExtensionFor(mime);
        var label = mime.StartsWith("image/", StringComparison.OrdinalIgnoreCase) ? "Image" : "File";
        var pattern = extension == ".jpg" ? "*.jpg;*.jpeg" : $"*{extension}";

        return $"{label} ({pattern})|{pattern}|All files (*.*)|*.*";
    }

    private const string XmpHeader = "http://ns.adobe.com/xap/1.0/\0";

    private sealed record PngChunk(string Type, byte[] Data, int Start, int TotalLength);

    private sealed record JpegSegment(byte Marker, byte[] Payload);

    private static async Task<byte[]> ReadCappedAsync(string path)
    {
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        int read;
        while ((read = await stream.ReadAsync(chunk).ConfigureAwait(true)) > 0)
        {
            if (buffer.Length + read > MaxOpenFileBytes)
                throw new InvalidOperationException(
                    $"image exceeds the {MaxOpenFileBytes} byte open limit: {path}");
            await buffer.WriteAsync(chunk, 0, read).ConfigureAwait(true);
        }
        return buffer.ToArray();
    }

    private static string WithMimeExtension(string path, string mime)
    {
        var expected = KnownExtensionForMime(mime);
        if (expected is null) return path;
        var current = Path.GetExtension(path);
        if (current.Equals(expected, StringComparison.OrdinalIgnoreCase)) return path;
        if (mime.Equals("image/jpeg", StringComparison.OrdinalIgnoreCase) &&
            (current.Equals(".jpeg", StringComparison.OrdinalIgnoreCase) ||
             current.Equals(".jfif", StringComparison.OrdinalIgnoreCase)))
            return path;
        return Path.ChangeExtension(path, expected);
    }

    private static string? KnownExtensionForMime(string mime) => mime.ToLowerInvariant() switch
    {
        "image/png" => ".png",
        "image/jpeg" or "image/jpg" => ".jpg",
        "image/webp" => ".webp",
        "image/gif" => ".gif",
        "image/bmp" => ".bmp",
        "image/avif" => ".avif",
        "image/svg+xml" => ".svg",
        "image/tiff" => ".tiff",
        "application/json" => ".json",
        "text/plain" => ".txt",
        _ => null,
    };

    private async Task<byte[]> TryAttachSourceMetadataAsync(byte[] bytes, string mime)
    {
        var sourcePath = _sourcePath;
        if (sourcePath is null || bytes.Length == 0) return bytes;
        if (!File.Exists(sourcePath))
        {
            _sourcePath = null;
            return bytes;
        }
        try
        {
            var sourceBytes = await ReadCappedAsync(sourcePath).ConfigureAwait(true);
            if (bytes.AsSpan().SequenceEqual(sourceBytes)) return bytes;
            byte[]? result = null;
            if (mime.Equals("image/png", StringComparison.OrdinalIgnoreCase))
                result = AttachMetadataToPng(bytes, sourceBytes);
            else if (mime.Equals("image/jpeg", StringComparison.OrdinalIgnoreCase) ||
                     mime.Equals("image/jpg", StringComparison.OrdinalIgnoreCase))
                result = AttachMetadataToJpeg(bytes, sourceBytes);
            return result ?? bytes;
        }
        catch (Exception ex)
        {
            Trace.WriteLine($"[meme-fryer] source metadata not copied: {ex.Message}");
            return bytes;
        }
    }

    private static string? PngTextKeyword(byte[] data)
    {
        var zero = data.AsSpan().IndexOf((byte)0);
        if (zero <= 0) return null;
        return Encoding.Latin1.GetString(data, 0, zero);
    }

    private static byte[]? AttachMetadataToPng(byte[] output, byte[] source)
    {
        if (!IsPng(output)) return null;
        if (!IsPng(source) && !IsJpeg(source)) return null;
        var outputChunks = ParsePngChunks(output);
        if (outputChunks is null || outputChunks.Count == 0) return null;
        var present = new HashSet<string>(outputChunks.Select(c => c.Type));
        var textKeywords = new HashSet<string>();
        foreach (var chunk in outputChunks)
        {
            if (chunk.Type is "tEXt" or "zTXt" or "iTXt")
            {
                var keyword = PngTextKeyword(chunk.Data);
                if (keyword is not null) textKeywords.Add(keyword);
            }
        }
        var colorChunks = new List<byte[]>();
        var otherChunks = new List<byte[]>();
        var dimensions = PngDimensions(output);
        if (IsPng(source))
        {
            var sourceChunks = ParsePngChunks(source);
            if (sourceChunks is null) return null;
            foreach (var chunk in sourceChunks)
            {
                if (chunk.Type is "iCCP" or "gAMA" or "cHRM" or "sRGB") continue;
                var isSingleton = chunk.Type is "eXIf" or "pHYs";
                var isText = chunk.Type is "tEXt" or "zTXt" or "iTXt";
                if (!isSingleton && !isText) continue;
                if (isSingleton && present.Contains(chunk.Type)) continue;
                string? textKeyword = null;
                if (isText)
                {
                    textKeyword = PngTextKeyword(chunk.Data);
                    if (textKeyword is null || textKeywords.Contains(textKeyword)) continue;
                }
                if (!PngChunkCrcValid(source, chunk)) continue;
                byte[] raw;
                if (chunk.Type == "eXIf")
                {
                    if (dimensions is null) continue;
                    var patched = TryPatchExif(chunk.Data, dimensions.Value.Width, dimensions.Value.Height);
                    if (patched is null) continue;
                    raw = BuildPngChunk("eXIf", patched);
                }
                else
                {
                    raw = source.AsSpan(chunk.Start, chunk.TotalLength).ToArray();
                }
                if (isSingleton) present.Add(chunk.Type);
                if (textKeyword is not null) textKeywords.Add(textKeyword);
                otherChunks.Add(raw);
            }
        }
        else
        {
            var segments = ParseJpegSegments(source);
            var exif = segments
                .Where(s => s.Marker == 0xE1 && HasPrefix(s.Payload, "Exif\0\0"))
                .Select(s => s.Payload.AsSpan(6).ToArray())
                .FirstOrDefault();
            if (exif is not null && !present.Contains("eXIf") && dimensions is not null)
            {
                var patched = TryPatchExif(exif, dimensions.Value.Width, dimensions.Value.Height);
                if (patched is not null) otherChunks.Add(BuildPngChunk("eXIf", patched));
            }
            var profile = JpegIccProfile(segments);
            if (profile is not null && !present.Contains("iCCP"))
                colorChunks.Add(BuildPngChunk("iCCP", PngIccData(profile)));
            var xmp = segments
                .Where(s => s.Marker == 0xE1 && HasPrefix(s.Payload, XmpHeader))
                .Select(s => s.Payload.AsSpan(XmpHeader.Length).ToArray())
                .FirstOrDefault();
            if (xmp is not null && !present.Contains("iTXt"))
                otherChunks.Add(BuildPngChunk("iTXt", PngXmpTextData(xmp)));
            var phys = JpegPhysData(segments);
            if (phys is not null && !present.Contains("pHYs"))
                otherChunks.Add(BuildPngChunk("pHYs", phys));
        }
        if (colorChunks.Count == 0 && otherChunks.Count == 0) return null;
        var ihdrEnd = outputChunks[0].Start + outputChunks[0].TotalLength;
        var firstIdat = outputChunks.FirstOrDefault(c => c.Type == "IDAT");
        var idatStart = firstIdat is null ? output.Length : firstIdat.Start;
        if (idatStart < ihdrEnd) return null;
        using var result = new MemoryStream(output.Length + 4096);
        result.Write(output, 0, ihdrEnd);
        foreach (var raw in colorChunks) result.Write(raw, 0, raw.Length);
        result.Write(output, ihdrEnd, idatStart - ihdrEnd);
        foreach (var raw in otherChunks) result.Write(raw, 0, raw.Length);
        result.Write(output, idatStart, output.Length - idatStart);
        return result.ToArray();
    }

    private static byte[]? AttachMetadataToJpeg(byte[] output, byte[] source)
    {
        if (!IsJpeg(output)) return null;
        if (!IsPng(source) && !IsJpeg(source)) return null;
        var outputSegments = ParseJpegSegments(output);
        var presentExif = outputSegments.Any(s => s.Marker == 0xE1 && HasPrefix(s.Payload, "Exif\0\0"));
        var presentXmp = outputSegments.Any(s => s.Marker == 0xE1 && HasPrefix(s.Payload, XmpHeader));
        var presentIcc = outputSegments.Any(s => s.Marker == 0xE2 && HasPrefix(s.Payload, "ICC_PROFILE\0"));
        var dimensions = JpegDimensions(output);
        var insert = new List<byte[]>();
        void AddSegment(byte marker, byte[] payload)
        {
            if (payload.Length > 65533) return;
            insert.Add(BuildJpegSegment(marker, payload));
        }
        void AddIccProfile(byte[] profile)
        {
            if (presentIcc || profile.Length == 0) return;
            var chunks = new List<byte[]>();
            for (var offset = 0; offset < profile.Length; offset += 65519)
            {
                var take = Math.Min(65519, profile.Length - offset);
                chunks.Add(profile.AsSpan(offset, take).ToArray());
            }
            if (chunks.Count == 0 || chunks.Count > 255) return;
            for (var i = 0; i < chunks.Count; i++)
            {
                var header = Encoding.ASCII.GetBytes("ICC_PROFILE\0");
                using var stream = new MemoryStream(14 + chunks[i].Length);
                stream.Write(header, 0, header.Length);
                stream.WriteByte((byte)(i + 1));
                stream.WriteByte((byte)chunks.Count);
                stream.Write(chunks[i], 0, chunks[i].Length);
                AddSegment(0xE2, stream.ToArray());
            }
        }
        if (IsJpeg(source))
        {
            var segments = ParseJpegSegments(source);
            if (!presentExif && dimensions is not null)
            {
                var exif = segments
                    .Where(s => s.Marker == 0xE1 && HasPrefix(s.Payload, "Exif\0\0"))
                    .Select(s => s.Payload.AsSpan(6).ToArray())
                    .FirstOrDefault();
                var patched = exif is null ? null : TryPatchExif(exif, dimensions.Value.Width, dimensions.Value.Height);
                if (patched is not null)
                    AddSegment(0xE1, ConcatBytes(Encoding.ASCII.GetBytes("Exif\0\0"), patched));
            }
            if (!presentXmp)
            {
                var xmp = segments.Where(s => s.Marker == 0xE1 && HasPrefix(s.Payload, XmpHeader)).Select(s => s.Payload).FirstOrDefault();
                if (xmp is not null) AddSegment(0xE1, xmp);
            }
            var profile = JpegIccProfile(segments);
            if (profile is not null) AddIccProfile(profile);
        }
        else
        {
            var chunks = ParsePngChunks(source);
            if (chunks is null) return null;
            if (!presentExif && dimensions is not null)
            {
                var exifChunk = chunks.FirstOrDefault(c => c.Type == "eXIf");
                var patched = exifChunk is null ? null : TryPatchExif(exifChunk.Data, dimensions.Value.Width, dimensions.Value.Height);
                if (patched is not null)
                    AddSegment(0xE1, ConcatBytes(Encoding.ASCII.GetBytes("Exif\0\0"), patched));
            }
            if (!presentXmp)
            {
                var xmp = chunks
                    .Where(c => c.Type is "iTXt" or "tEXt" or "zTXt")
                    .Select(c => PngXmpFromTextChunk(c))
                    .FirstOrDefault(v => v is not null);
                if (xmp is not null)
                    AddSegment(0xE1, ConcatBytes(Encoding.ASCII.GetBytes(XmpHeader), xmp));
            }
        }
        if (insert.Count == 0) return null;
        var insertAt = 2;
        var first = outputSegments.FirstOrDefault();
        if (first is not null && first.Marker == 0xE0)
            insertAt = 2 + 2 + (2 + first.Payload.Length);
        if (insertAt > output.Length) return null;
        using var result = new MemoryStream(output.Length + 4096);
        result.Write(output, 0, insertAt);
        foreach (var segment in insert) result.Write(segment, 0, segment.Length);
        result.Write(output, insertAt, output.Length - insertAt);
        return result.ToArray();
    }

    private static bool IsPng(byte[] data) =>
        data.Length >= 8 &&
        data.AsSpan(0, 8).SequenceEqual(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A });

    private static bool IsJpeg(byte[] data) =>
        data.Length >= 2 && data[0] == 0xFF && data[1] == 0xD8;

    private static (int Width, int Height)? PngDimensions(byte[] data)
    {
        if (!IsPng(data) || data.Length < 24) return null;
        return ((int)BinaryPrimitives.ReadUInt32BigEndian(data.AsSpan(16, 4)),
                (int)BinaryPrimitives.ReadUInt32BigEndian(data.AsSpan(20, 4)));
    }

    private static (int Width, int Height)? JpegDimensions(byte[] data)
    {
        foreach (var segment in ParseJpegSegments(data))
        {
            if (segment.Marker is 0xC0 or 0xC1 or 0xC2 && segment.Payload.Length >= 5)
            {
                return (BinaryPrimitives.ReadUInt16BigEndian(segment.Payload.AsSpan(3, 2)),
                        BinaryPrimitives.ReadUInt16BigEndian(segment.Payload.AsSpan(1, 2)));
            }
        }
        return null;
    }

    private static List<PngChunk>? ParsePngChunks(byte[] data)
    {
        if (!IsPng(data)) return null;
        var chunks = new List<PngChunk>();
        var pos = 8;
        while (pos + 8 <= data.Length)
        {
            var length = BinaryPrimitives.ReadUInt32BigEndian(data.AsSpan(pos, 4));
            if (length > int.MaxValue || pos + 12L + (long)length > data.Length) return null;
            var type = Encoding.ASCII.GetString(data, pos + 4, 4);
            if (type.Any(ch => !char.IsAsciiLetter(ch))) return null;
            var chunkData = data.AsSpan(pos + 8, (int)length).ToArray();
            chunks.Add(new PngChunk(type, chunkData, pos, 12 + (int)length));
            pos += 12 + (int)length;
            if (type == "IEND") break;
        }
        return chunks.Count > 0 ? chunks : null;
    }

    private static bool PngChunkCrcValid(byte[] data, PngChunk chunk)
    {
        var stored = BinaryPrimitives.ReadUInt32BigEndian(data.AsSpan(chunk.Start + 8 + chunk.Data.Length, 4));
        return PngCrc32(data.AsSpan(chunk.Start + 4, 4 + chunk.Data.Length)) == stored;
    }

    private static byte[] BuildPngChunk(string type, byte[] data)
    {
        var typeBytes = Encoding.ASCII.GetBytes(type);
        using var stream = new MemoryStream(12 + data.Length);
        Span<byte> word = stackalloc byte[4];
        BinaryPrimitives.WriteUInt32BigEndian(word, (uint)data.Length);
        stream.Write(word);
        stream.Write(typeBytes, 0, typeBytes.Length);
        stream.Write(data, 0, data.Length);
        var crcInput = new byte[typeBytes.Length + data.Length];
        typeBytes.CopyTo(crcInput, 0);
        data.CopyTo(crcInput, typeBytes.Length);
        BinaryPrimitives.WriteUInt32BigEndian(word, PngCrc32(crcInput));
        stream.Write(word);
        return stream.ToArray();
    }

    private static uint PngCrc32(ReadOnlySpan<byte> data)
    {
        var crc = 0xFFFFFFFFu;
        foreach (var value in data)
        {
            crc ^= value;
            for (var bit = 0; bit < 8; bit++)
                crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xEDB88320u : crc >> 1;
        }
        return crc ^ 0xFFFFFFFFu;
    }

    private static List<JpegSegment> ParseJpegSegments(byte[] data)
    {
        var segments = new List<JpegSegment>();
        if (!IsJpeg(data)) return segments;
        var pos = 2;
        while (pos + 1 < data.Length)
        {
            if (data[pos] != 0xFF) break;
            var marker = data[pos + 1];
            while (marker == 0xFF)
            {
                pos++;
                if (pos + 1 >= data.Length) return segments;
                marker = data[pos + 1];
            }
            if (marker == 0xDA) break;
            if (marker == 0xD8 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD9))
            {
                pos += 2;
                continue;
            }
            if (pos + 3 >= data.Length) break;
            var length = BinaryPrimitives.ReadUInt16BigEndian(data.AsSpan(pos + 2, 2));
            if (length < 2 || pos + 2 + length > data.Length) break;
            var payload = data.AsSpan(pos + 4, length - 2).ToArray();
            segments.Add(new JpegSegment(marker, payload));
            pos += 2 + length;
        }
        return segments;
    }

    private static byte[] BuildJpegSegment(byte marker, byte[] payload)
    {
        using var stream = new MemoryStream(payload.Length + 4);
        stream.WriteByte(0xFF);
        stream.WriteByte(marker);
        Span<byte> word = stackalloc byte[2];
        BinaryPrimitives.WriteUInt16BigEndian(word, (ushort)(payload.Length + 2));
        stream.Write(word);
        stream.Write(payload, 0, payload.Length);
        return stream.ToArray();
    }

    private static byte[]? JpegIccProfile(List<JpegSegment> segments)
    {
        var parts = new List<(byte Seq, byte[] Data)>();
        foreach (var segment in segments)
        {
            if (segment.Marker != 0xE2 || segment.Payload.Length < 14 || !HasPrefix(segment.Payload, "ICC_PROFILE\0"))
                continue;
            parts.Add((segment.Payload[12], segment.Payload.AsSpan(14).ToArray()));
        }
        if (parts.Count == 0) return null;
        parts.Sort((a, b) => a.Seq.CompareTo(b.Seq));
        using var stream = new MemoryStream();
        foreach (var part in parts) stream.Write(part.Data, 0, part.Data.Length);
        return stream.ToArray();
    }

    private static byte[]? JpegPhysData(List<JpegSegment> segments)
    {
        foreach (var segment in segments)
        {
            if (segment.Marker != 0xE0 || segment.Payload.Length < 12 || !HasPrefix(segment.Payload, "JFIF\0"))
                continue;
            var units = segment.Payload[7];
            var xDensity = BinaryPrimitives.ReadUInt16BigEndian(segment.Payload.AsSpan(8, 2));
            var yDensity = BinaryPrimitives.ReadUInt16BigEndian(segment.Payload.AsSpan(10, 2));
            if (xDensity == 0 || yDensity == 0) return null;
            int xPpm;
            int yPpm;
            if (units == 1)
            {
                xPpm = (int)Math.Round(xDensity * 39.3700787402);
                yPpm = (int)Math.Round(yDensity * 39.3700787402);
            }
            else if (units == 2)
            {
                xPpm = xDensity * 100;
                yPpm = yDensity * 100;
            }
            else
            {
                return null;
            }
            var data = new byte[9];
            BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(0, 4), (uint)xPpm);
            BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(4, 4), (uint)yPpm);
            data[8] = 1;
            return data;
        }
        return null;
    }

    private static byte[] PngIccData(byte[] profile)
    {
        var name = Encoding.ASCII.GetBytes("ICC Profile");
        using var compressedStream = new MemoryStream();
        using (var zlib = new ZLibStream(compressedStream, CompressionMode.Compress, leaveOpen: true))
        {
            zlib.Write(profile, 0, profile.Length);
        }
        var compressed = compressedStream.ToArray();
        var data = new byte[name.Length + 2 + compressed.Length];
        name.CopyTo(data, 0);
        compressed.CopyTo(data, name.Length + 2);
        return data;
    }

    private static byte[] PngXmpTextData(byte[] xml)
    {
        var keyword = Encoding.ASCII.GetBytes("XML:com.adobe.xmp");
        using var stream = new MemoryStream(keyword.Length + 5 + xml.Length);
        stream.Write(keyword, 0, keyword.Length);
        stream.WriteByte(0);
        stream.WriteByte(0);
        stream.WriteByte(0);
        stream.WriteByte(0);
        stream.WriteByte(0);
        stream.Write(xml, 0, xml.Length);
        return stream.ToArray();
    }

    private static byte[]? PngXmpFromTextChunk(PngChunk chunk)
    {
        var data = chunk.Data;
        var zero = data.AsSpan().IndexOf((byte)0);
        if (zero < 0) return null;
        if (Encoding.ASCII.GetString(data, 0, zero) != "XML:com.adobe.xmp") return null;
        if (chunk.Type == "tEXt") return data.AsSpan(zero + 1).ToArray();
        if (chunk.Type == "zTXt")
        {
            if (zero + 1 >= data.Length || data[zero + 1] != 0) return null;
            return TryDecompressZlib(data.AsSpan(zero + 2).ToArray());
        }
        if (chunk.Type != "iTXt" || zero + 3 >= data.Length) return null;
        var compressed = data[zero + 1] == 1;
        var pos = zero + 3;
        var languageEnd = data.AsSpan(pos).IndexOf((byte)0);
        if (languageEnd < 0) return null;
        pos += languageEnd + 1;
        if (pos > data.Length) return null;
        var translatedEnd = data.AsSpan(pos).IndexOf((byte)0);
        if (translatedEnd < 0) return null;
        pos += translatedEnd + 1;
        var text = data.AsSpan(pos).ToArray();
        return compressed ? TryDecompressZlib(text) : text;
    }

    private static byte[]? TryDecompressZlib(byte[] data)
    {
        try
        {
            using var input = new MemoryStream(data, writable: false);
            using var zlib = new ZLibStream(input, CompressionMode.Decompress);
            using var output = new MemoryStream();
            zlib.CopyTo(output);
            return output.ToArray();
        }
        catch (Exception)
        {
            return null;
        }
    }

    private static bool HasPrefix(byte[] data, string asciiPrefix)
    {
        var prefix = Encoding.ASCII.GetBytes(asciiPrefix);
        return data.Length >= prefix.Length && data.AsSpan(0, prefix.Length).SequenceEqual(prefix);
    }

    private static byte[] ConcatBytes(byte[] first, byte[] second)
    {
        var result = new byte[first.Length + second.Length];
        first.CopyTo(result, 0);
        second.CopyTo(result, first.Length);
        return result;
    }

    private static byte[]? TryPatchExif(byte[] tiff, int width, int height)
    {
        if (tiff.Length < 8 || width <= 0 || height <= 0) return null;
        bool littleEndian;
        if (tiff[0] == (byte)'I' && tiff[1] == (byte)'I') littleEndian = true;
        else if (tiff[0] == (byte)'M' && tiff[1] == (byte)'M') littleEndian = false;
        else return null;
        if (ReadTiffU16(tiff, 2, littleEndian) != 42) return null;
        var copy = tiff.ToArray();
        var exifOffset = 0u;
        if (!PatchTiffIfd(copy, ReadTiffU32(copy, 4, littleEndian), littleEndian, width, height, ref exifOffset))
            return null;
        if (exifOffset != 0)
            PatchTiffIfd(copy, exifOffset, littleEndian, width, height, ref exifOffset);
        return copy;
    }

    private static bool PatchTiffIfd(byte[] tiff, uint offset, bool littleEndian, int width, int height, ref uint exifOffset)
    {
        if (offset == 0 || offset + 2 > (uint)tiff.Length) return false;
        var count = ReadTiffU16(tiff, (int)offset, littleEndian);
        var entries = offset + 2;
        if (entries + (uint)count * 12 > (uint)tiff.Length) return false;
        for (var i = 0; i < count; i++)
        {
            var entry = (int)(entries + (uint)i * 12);
            var tag = ReadTiffU16(tiff, entry, littleEndian);
            var type = ReadTiffU16(tiff, entry + 2, littleEndian);
            var valueCount = ReadTiffU32(tiff, entry + 4, littleEndian);
            var valueAt = entry + 8;
            switch (tag)
            {
                case 0x0112:
                    SetTiffValue(tiff, valueAt, type, valueCount, 1, littleEndian);
                    break;
                case 0x0100:
                case 0xA002:
                    SetTiffValue(tiff, valueAt, type, valueCount, (uint)width, littleEndian);
                    break;
                case 0x0101:
                case 0xA003:
                    SetTiffValue(tiff, valueAt, type, valueCount, (uint)height, littleEndian);
                    break;
                case 0x8769 when type == 4 && valueCount == 1:
                    exifOffset = ReadTiffU32(tiff, valueAt, littleEndian);
                    break;
            }
        }
        return true;
    }

    private static void SetTiffValue(byte[] tiff, int at, ushort type, uint count, uint value, bool littleEndian)
    {
        if (count != 1) return;
        if (type == 3 && value <= ushort.MaxValue)
        {
            WriteTiffU16(tiff, at, (ushort)value, littleEndian);
            tiff[at + 2] = 0;
            tiff[at + 3] = 0;
        }
        else if (type == 4)
        {
            WriteTiffU32(tiff, at, value, littleEndian);
        }
    }

    private static ushort ReadTiffU16(byte[] data, int at, bool littleEndian) =>
        littleEndian
            ? BinaryPrimitives.ReadUInt16LittleEndian(data.AsSpan(at, 2))
            : BinaryPrimitives.ReadUInt16BigEndian(data.AsSpan(at, 2));

    private static uint ReadTiffU32(byte[] data, int at, bool littleEndian) =>
        littleEndian
            ? BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(at, 4))
            : BinaryPrimitives.ReadUInt32BigEndian(data.AsSpan(at, 4));

    private static void WriteTiffU16(byte[] data, int at, ushort value, bool littleEndian)
    {
        if (littleEndian) BinaryPrimitives.WriteUInt16LittleEndian(data.AsSpan(at, 2), value);
        else BinaryPrimitives.WriteUInt16BigEndian(data.AsSpan(at, 2), value);
    }

    private static void WriteTiffU32(byte[] data, int at, uint value, bool littleEndian)
    {
        if (littleEndian) BinaryPrimitives.WriteUInt32LittleEndian(data.AsSpan(at, 4), value);
        else BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(at, 4), value);
    }

    private static string MimeFromPath(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".png" => "image/png",
        ".jpg" or ".jpeg" or ".jfif" => "image/jpeg",
        ".webp" => "image/webp",
        ".gif" => "image/gif",
        ".bmp" => "image/bmp",
        ".avif" => "image/avif",
        ".svg" => "image/svg+xml",
        ".tif" or ".tiff" => "image/tiff",
        ".ico" => "image/x-icon",
        ".json" => "application/json",
        ".txt" => "text/plain",
        _ => "application/octet-stream",
    };
}
