using System.Diagnostics;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MemeFryer.Desktop;

internal sealed class MainForm : Form
{
    private readonly string _appDir;
    private readonly bool _dev;
    private readonly string? _selfCheckReportPath;
    private readonly WebView2 _webView = new();
    private readonly TaskCompletionSource<bool> _firstNavigation =
        new(TaskCreationOptions.RunContinuationsAsynchronously);
    private Bridge? _bridge;
    private ChromeResult? _chrome;

    private const int WmSettingChange = 0x001A;

    private int _selfCheckExitCode = 1;

    internal MainForm(string appDir, bool dev, string? selfCheckReportPath = null)
    {
        _appDir = appDir;
        _dev = dev;
        _selfCheckReportPath = selfCheckReportPath;

        Text = "Bytefry";
        Icon = AppIcon.ForWindow();
        AutoScaleMode = AutoScaleMode.Dpi;
        MinimumSize = new Size(760, 520);
        ClientSize = new Size(1180, 800);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = AppPaths.WindowBackground;

        if (_selfCheckReportPath is not null)
        {
            StartPosition = FormStartPosition.Manual;
            Location = new Point(-32000, -32000);
            ShowInTaskbar = false;
        }

        _webView.Dock = DockStyle.Fill;
        _webView.DefaultBackgroundColor = AppPaths.WindowBackground;
        Controls.Add(_webView);

        Load += OnLoaded;
    }

    protected override bool ShowWithoutActivation => _selfCheckReportPath is not null;

    internal ChromeResult? Chrome => _chrome;

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);

        ApplyWindowChrome("window created");
    }

    protected override void WndProc(ref Message m)
    {
        base.WndProc(ref m);

        if (m.Msg == WmSettingChange && IsHandleCreated)
            ApplyWindowChrome("system settings changed");
    }

    private void ApplyWindowChrome(string why)
    {
        var result = WindowChrome.Apply(Handle);
        _chrome = result;
        Trace.WriteLine($"[meme-fryer] title bar ({why}): {result.Plan.Reason}; {result.Detail}");
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var parameters = base.CreateParams;
            if (_selfCheckReportPath is not null)
            {
                const int WsExNoActivate = 0x08000000;
                parameters.ExStyle |= WsExNoActivate;
            }

            return parameters;
        }
    }

    private async void OnLoaded(object? sender, EventArgs e)
    {
        try
        {
            await InitializeWebViewAsync();
        }
        catch (Exception ex)
        {
            Trace.WriteLine($"[meme-fryer] browser engine failed: {ex}");

            if (_selfCheckReportPath is not null)
            {
                Console.Error.WriteLine($"[meme-fryer] self-check failed: the browser engine did not start: {ex.Message}");
                await SelfCheck.WriteFailureAsync(_selfCheckReportPath, _appDir,
                    "the browser engine did not start", ex);
                Close();
                return;
            }

            MessageBox.Show(
                "The embedded browser could not start.\n\n" + ex.Message +
                "\n\nThe WebView2 Runtime (Microsoft Edge WebView2) must be installed. " +
                "It ships with Windows 11 and current Windows 10 updates.",
                "Bytefry — WebView2 unavailable",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            Close();
        }
    }

    private async Task InitializeWebViewAsync()
    {
        var userDataDir = AppPaths.ResolveUserDataDir();
        var environment = await CoreWebView2Environment.CreateAsync(
            browserExecutableFolder: null,
            userDataFolder: userDataDir);

        await _webView.EnsureCoreWebView2Async(environment);

        var core = _webView.CoreWebView2;

        core.Settings.AreDevToolsEnabled = _dev;
        core.Settings.AreDefaultContextMenusEnabled = _dev;
        core.Settings.AreBrowserAcceleratorKeysEnabled = _dev;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = true;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsSwipeNavigationEnabled = false;

        core.SetVirtualHostNameToFolderMapping(
            AppPaths.VirtualHost,
            _appDir,
            CoreWebView2HostResourceAccessKind.DenyCors);

        _bridge = new Bridge(this, _appDir, userDataDir, _dev, () => core.Environment.BrowserVersionString);

        core.WebMessageReceived += OnWebMessageReceived;
        core.NavigationStarting += OnNavigationStarting;
        core.NavigationCompleted += OnNavigationCompleted;
        core.NewWindowRequested += OnNewWindowRequested;
        core.PermissionRequested += OnPermissionRequested;

        await core.AddScriptToExecuteOnDocumentCreatedAsync(BridgeScript.Source);

        core.Navigate($"https://{AppPaths.VirtualHost}/index.html");
        Trace.WriteLine($"[meme-fryer] navigated to https://{AppPaths.VirtualHost}/index.html -> {_appDir}");

        if (_selfCheckReportPath is not null)
            await RunSelfCheckAsync(core);
    }

    private async Task RunSelfCheckAsync(Microsoft.Web.WebView2.Core.CoreWebView2 core)
    {
        var code = 1;
        try
        {
            var loaded = await _firstNavigation.Task.WaitAsync(TimeSpan.FromSeconds(30));
            if (loaded)
            {
                code = await SelfCheck.RunAsync(core, this, _selfCheckReportPath!, _appDir);
            }
            else
            {
                Console.Error.WriteLine("[meme-fryer] self-check failed: the page did not finish loading within 30 seconds");
                await SelfCheck.WriteFailureAsync(_selfCheckReportPath!, _appDir,
                    "the page did not finish loading within 30 seconds", null);
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[meme-fryer] self-check failed: {ex.GetType().Name}: {ex.Message}");
            await SelfCheck.WriteFailureAsync(_selfCheckReportPath!, _appDir,
                "the self-check did not complete", ex);
            code = 1;
        }

        _selfCheckExitCode = code;
        Close();
    }

    internal int SelfCheckExitCode => _selfCheckExitCode;

    private void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (e.IsSuccess) _firstNavigation.TrySetResult(true);
        else
        {
            _firstNavigation.TrySetResult(false);
            Trace.WriteLine($"[meme-fryer] navigation failed: {e.WebErrorStatus}");
        }
    }

    private async void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            if (IsDisposed) return;

            var bridge = _bridge;
            if (bridge is null) return;

            var reply = await bridge.HandleAsync(e.WebMessageAsJson);
            if (reply is null) return;
            if (IsDisposed || !_webView.IsHandleCreated) return;

            var core = _webView.CoreWebView2;
            if (core is null) return;

            core.PostWebMessageAsJson(reply);
        }
        catch (Exception ex)
        {
            Trace.WriteLine($"[meme-fryer] web message failed: {ex}");
        }
    }

    private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (IsAllowedUrl(e.Uri)) return;

        e.Cancel = true;
        Trace.WriteLine($"[meme-fryer] blocked navigation: {e.Uri}");
    }

    private void OnNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        Trace.WriteLine($"[meme-fryer] blocked new window: {e.Uri}");
    }

    private void OnPermissionRequested(object? sender, CoreWebView2PermissionRequestedEventArgs e)
    {
        e.State = CoreWebView2PermissionState.Deny;
        e.Handled = true;
        Trace.WriteLine($"[meme-fryer] denied permission: {e.PermissionKind} ({e.Uri})");
    }

    private static bool IsAllowedUrl(string url)
    {
        if (string.IsNullOrEmpty(url)) return false;

        if (url.StartsWith($"https://{AppPaths.VirtualHost}/", StringComparison.OrdinalIgnoreCase) ||
            url.Equals($"https://{AppPaths.VirtualHost}", StringComparison.OrdinalIgnoreCase))
            return true;

        return url.StartsWith("about:", StringComparison.OrdinalIgnoreCase)
               || url.StartsWith("data:", StringComparison.OrdinalIgnoreCase)
               || url.StartsWith("blob:", StringComparison.OrdinalIgnoreCase);
    }
}
