namespace MemeFryer.Desktop;

internal static class AppIcon
{
    internal const string ResourceName = "MemeFryer.Desktop.Assets.MemeFryer.ico";

    internal static Icon ForWindow() => Load(SystemInformation.IconSize);

    internal static Icon Load(Size size)
    {
        using var stream = typeof(AppIcon).Assembly.GetManifestResourceStream(ResourceName)
            ?? throw new InvalidOperationException(
                $"the window icon resource is missing from the assembly: {ResourceName}");

        return new Icon(stream, size);
    }
}
