using System.Diagnostics;
using System.Runtime.InteropServices;

namespace MemeFryer.Desktop;

internal static class WindowChrome
{
    private const int DarkModeAttribute = 20;

    private const int DarkModeAttributeBefore20H1 = 19;

    private const int FirstDarkBuild = 17763;

    private const int DocumentedDarkBuild = 18985;

    private const int CaptionColorAttribute = 35;
    private const int CaptionTextColorAttribute = 36;
    private const int FirstCaptionColorBuild = 22000;

    private const int ColorDefault = unchecked((int)0xFFFFFFFF);

    internal static readonly Color CaptionColor = Color.FromArgb(0x0E, 0x13, 0x1A);

    internal static readonly Color CaptionTextColor = Color.FromArgb(0xE7, 0xEE, 0xF7);

    internal static ChromePlan Decide(Version version, bool highContrast)
    {
        var build = version.Major >= 10 ? version.Build : 0;

        if (build < FirstDarkBuild)
            return new ChromePlan(0, false, false, null, null,
                $"build {version} predates the immersive dark title bar (Windows 10 1809): the caption stays the system's");

        var attribute = build >= DocumentedDarkBuild ? DarkModeAttribute : DarkModeAttributeBefore20H1;

        if (highContrast)
        {
            return new ChromePlan(attribute, false, build >= FirstCaptionColorBuild, null, null,
                "high contrast is on: the system palette owns the caption");
        }

        if (build >= FirstCaptionColorBuild)
        {
            return new ChromePlan(attribute, true, true, CaptionColor, CaptionTextColor,
                "dark caption, painted in the app's own header colour");
        }

        return new ChromePlan(attribute, true, false, null, null,
            "dark caption; Windows 10 has no caption colour attribute, so the frame and text stay the system's");
    }

    internal static ChromePlan Decide() => Decide(Environment.OSVersion.Version, SystemInformation.HighContrast);

    internal static ChromeResult Apply(IntPtr window) => Apply(window, Decide(), DwmApi.Instance);

    internal static ChromeResult Apply(IntPtr window, ChromePlan plan, IDwmApi dwm)
    {
        if (window == IntPtr.Zero)
            return new ChromeResult(plan, false, false, null, "no native window handle yet");

        var notes = new List<string>();
        var darkAccepted = true;
        var captionAccepted = true;

        if (plan.Supported)
            darkAccepted = Set(dwm, window, plan.DarkModeAttribute, plan.DarkTitleBar ? 1 : 0, "dark title bar", notes);

        if (plan.SupportsCaptionColor)
        {
            var fill = Set(dwm, window, CaptionColorAttribute, ColorValue(plan.CaptionColor), "caption color", notes);
            var text = Set(dwm, window, CaptionTextColorAttribute, ColorValue(plan.CaptionTextColor), "caption text color", notes);

            captionAccepted = fill && text;
            if (!captionAccepted)
            {
                Set(dwm, window, CaptionColorAttribute, ColorDefault, "caption color handed back", notes);
                Set(dwm, window, CaptionTextColorAttribute, ColorDefault, "caption text color handed back", notes);
                notes.Add("the caption colors went back to the system");
            }
        }

        var observed = plan.Supported ? ReadBack(dwm, window, plan.DarkModeAttribute, notes) : null;

        return new ChromeResult(plan, darkAccepted, captionAccepted, observed, string.Join("; ", notes));
    }

    internal static IReadOnlyList<string> MissingCaptionStyles(IntPtr window)
    {
        const int GwlStyle = -16;
        const int WsCaption = 0x00C00000;
        const int WsSysMenu = 0x00080000;
        const int WsMinimizeBox = 0x00020000;
        const int WsMaximizeBox = 0x00010000;
        const int WsThickFrame = 0x00040000;

        var missing = new List<string>();
        if (window == IntPtr.Zero)
        {
            missing.Add("no window handle");
            return missing;
        }

        var style = GetWindowLongPtr(window, GwlStyle).ToInt64();

        if ((style & WsCaption) != WsCaption) missing.Add("WS_CAPTION (drag region)");
        if ((style & WsSysMenu) == 0) missing.Add("WS_SYSMENU (Alt+Space)");
        if ((style & WsMinimizeBox) == 0) missing.Add("WS_MINIMIZEBOX");
        if ((style & WsMaximizeBox) == 0) missing.Add("WS_MAXIMIZEBOX");
        if ((style & WsThickFrame) == 0) missing.Add("WS_THICKFRAME (resize border, Snap Layouts)");

        return missing;
    }

    private static int ColorValue(Color? color) =>
        color is { } value ? ColorTranslator.ToWin32(value) : ColorDefault;

    private static bool Set(IDwmApi dwm, IntPtr window, int attribute, int value, string what, List<string> notes)
    {
        try
        {
            var result = dwm.Set(window, attribute, value);
            if (result == 0)
            {
                notes.Add($"{what} {attribute}=0x{value:X8}");
                return true;
            }

            Trace.WriteLine($"[meme-fryer] title bar: {what} refused: DwmSetWindowAttribute({attribute}) returned 0x{result:X8}");
            notes.Add($"{what} {attribute} refused (0x{result:X8})");
            return false;
        }
        catch (Exception ex) when (IsMissingDwm(ex))
        {
            Trace.WriteLine($"[meme-fryer] title bar: {what} unavailable: {ex.Message}");
            notes.Add($"{what} unavailable ({ex.GetType().Name})");
            return false;
        }
    }

    private static int? ReadBack(IDwmApi dwm, IntPtr window, int attribute, List<string> notes)
    {
        try
        {
            var result = dwm.Get(window, attribute, out var value);
            if (result == 0) return value;

            Trace.WriteLine($"[meme-fryer] title bar: read back refused: DwmGetWindowAttribute({attribute}) returned 0x{result:X8}");
            notes.Add($"read back of {attribute} refused (0x{result:X8})");
            return null;
        }
        catch (Exception ex) when (IsMissingDwm(ex))
        {
            Trace.WriteLine($"[meme-fryer] title bar: read back unavailable: {ex.Message}");
            notes.Add($"read back unavailable ({ex.GetType().Name})");
            return null;
        }
    }

    private static bool IsMissingDwm(Exception ex) =>
        ex is DllNotFoundException or EntryPointNotFoundException;

    [DllImport("user32.dll")]
    private static extern IntPtr GetWindowLongPtr(IntPtr window, int index);
}

internal interface IDwmApi
{
    int Set(IntPtr window, int attribute, int value);

    int Get(IntPtr window, int attribute, out int value);
}

internal sealed class DwmApi : IDwmApi
{
    internal static readonly DwmApi Instance = new();

    public int Set(IntPtr window, int attribute, int value) =>
        DwmSetWindowAttribute(window, attribute, ref value, sizeof(int));

    public int Get(IntPtr window, int attribute, out int value) =>
        DwmGetWindowAttribute(window, attribute, out value, sizeof(int));

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
}

internal sealed record ChromePlan(
    int DarkModeAttribute,
    bool DarkTitleBar,
    bool SupportsCaptionColor,
    Color? CaptionColor,
    Color? CaptionTextColor,
    string Reason)
{
    internal bool Supported => DarkModeAttribute != 0;
}

internal sealed record ChromeResult(
    ChromePlan Plan,
    bool DarkModeAccepted,
    bool CaptionAccepted,
    int? DarkModeObserved,
    string Detail);
