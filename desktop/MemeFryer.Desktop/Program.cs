using System.Diagnostics;

namespace MemeFryer.Desktop;

internal static class Program
{
    private static void WriteUsage(TextWriter writer)
    {
        writer.WriteLine("Bytefry.exe [--selfcheck <report.json>]");
        writer.WriteLine("  --selfcheck  run the host off-screen, write a JSON report, exit 0 on pass");
    }

    [STAThread]
    private static int Main(string[] args)
    {
        string? selfCheckReport = null;
        for (var i = 0; i < args.Length; i++)
        {
            var arg = args[i];
            if (arg is "--selfcheck" or "-selfcheck")
            {
                if (i + 1 >= args.Length)
                {
                    Console.Error.WriteLine("--selfcheck needs a report path");
                    return 64;
                }

                var value = args[i + 1];
                if (string.IsNullOrWhiteSpace(value) || value.StartsWith('-'))
                {
                    WriteUsage(Console.Error);
                    return 64;
                }

                selfCheckReport = args[++i];
            }
            else if (arg.StartsWith("--selfcheck=", StringComparison.Ordinal))
            {
                var value = arg["--selfcheck=".Length..];
                if (string.IsNullOrWhiteSpace(value) || value.StartsWith('-'))
                {
                    WriteUsage(Console.Error);
                    return 64;
                }

                selfCheckReport = value;
            }
            else if (arg is "--help" or "-h" or "/?")
            {
                WriteUsage(Console.Out);
                return 0;
            }
            else
            {
                Console.Error.WriteLine($"unknown argument: {arg}");
                WriteUsage(Console.Error);
                return 64;
            }
        }

        ApplicationConfiguration.Initialize();

        string appDir;
        try
        {
            appDir = AppPaths.ResolveAppDir();
        }
        catch (DirectoryNotFoundException ex)
        {
            if (selfCheckReport is null)
            {
                MessageBox.Show(ex.Message, "Bytefry — app bundle missing",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            else
            {
                Console.Error.WriteLine($"[meme-fryer] self-check failed: {ex.Message}");
            }

            return 2;
        }

        var dev = AppPaths.IsDev;
        Trace.WriteLine($"[meme-fryer] app dir: {appDir} (dev={dev})");

        try
        {
            var form = new MainForm(appDir, dev, selfCheckReport);
            Application.Run(form);

            return selfCheckReport is null ? 0 : form.SelfCheckExitCode;
        }
        catch (Exception ex)
        {
            if (selfCheckReport is null)
            {
                MessageBox.Show(ex.ToString(), "Bytefry — failed to start",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            else
            {
                Console.Error.WriteLine(ex);
            }

            return 1;
        }
    }
}
