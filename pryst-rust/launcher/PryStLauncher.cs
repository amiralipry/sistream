using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("PrySt")]
[assembly: AssemblyProduct("PrySt Broadcast Studio (Rust Edition)")]
[assembly: AssemblyCompany("PrySt Studio")]
[assembly: AssemblyVersion("2.1.0.0")]
[assembly: AssemblyFileVersion("2.1.0.0")]

namespace PryStDesktop
{
    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        static void Main()
        {
            try { SetProcessDPIAware(); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }

    internal sealed class MainForm : Form
    {
        private const int WM_NCHITTEST = 0x84;
        private const int WM_NCLBUTTONDOWN = 0xA1;
        private const int HTCAPTION = 0x2;
        private const int HTLEFT = 10;
        private const int HTRIGHT = 11;
        private const int HTTOP = 12;
        private const int HTTOPLEFT = 13;
        private const int HTTOPRIGHT = 14;
        private const int HTBOTTOM = 15;
        private const int HTBOTTOMLEFT = 16;
        private const int HTBOTTOMRIGHT = 17;
        private const int RESIZE_BORDER = 6;

        private readonly WebView2 _webView;
        private readonly Label _splashLabel;
        private Process _backendProcess;
        private int _port;
        private readonly string _baseDir;
        private readonly string _dataDir;
        private readonly bool _isPortable;

        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("dwmapi.dll")]
        private static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref MARGINS pMarInset);

        [StructLayout(LayoutKind.Sequential)]
        private struct MARGINS
        {
            public int cxLeftWidth;
            public int cxRightWidth;
            public int cyTopHeight;
            public int cyBottomHeight;
        }

        public MainForm()
        {
            _baseDir = AppDomain.CurrentDomain.BaseDirectory;
            _isPortable = File.Exists(Path.Combine(_baseDir, "portable.flag"));
            _dataDir = _isPortable
                ? Path.Combine(_baseDir, "data")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PrySt", "data");
            Directory.CreateDirectory(_dataDir);

            Text = _isPortable ? "PrySt Studio (Portable)" : "PrySt Studio";
            FormBorderStyle = FormBorderStyle.None;
            BackColor = Color.FromArgb(20, 25, 32);
            StartPosition = FormStartPosition.CenterScreen;
            Padding = new Padding(0);

            var area = Screen.PrimaryScreen.WorkingArea;
            Width = Math.Min(1400, Math.Max(1000, area.Width - 60));
            Height = Math.Min(900, Math.Max(680, area.Height - 50));
            MinimumSize = new Size(900, 620);
            MaximizedBounds = area;

            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            _splashLabel = new Label
            {
                Dock = DockStyle.Fill,
                Text = "در حال راه‌اندازی استودیو PrySt...",
                ForeColor = Color.FromArgb(236, 240, 245),
                BackColor = Color.FromArgb(26, 32, 40),
                Font = new Font("Tahoma", 11.5f, FontStyle.Bold),
                TextAlign = ContentAlignment.MiddleCenter
            };

            _webView = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.FromArgb(20, 25, 32),
                Visible = false
            };

            Controls.Add(_webView);
            Controls.Add(_splashLabel);

            HandleCreated += (_, __) => ApplyModernFramelessChrome();
            Load += async (_, __) => await InitializeStudioAsync();
            Resize += (_, __) => ApplyModernFramelessChrome();
            FormClosing += (_, __) => StopBackendTree();
        }

        private void ApplyModernFramelessChrome()
        {
            try
            {
                // Windows 11 native rounded corners (DWMWCP_ROUND = 2, DWMWCP_DONOTROUND = 1 when maximized)
                int pref = WindowState == FormWindowState.Maximized ? 1 : 2;
                DwmSetWindowAttribute(Handle, 33, ref pref, sizeof(int));

                // Dark mode flag + subtle native drop shadow for borderless window
                int dark = 1;
                DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
                var margins = new MARGINS { cxLeftWidth = 1, cxRightWidth = 1, cyTopHeight = 1, cyBottomHeight = 1 };
                DwmExtendFrameIntoClientArea(Handle, ref margins);
            }
            catch { }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCHITTEST && WindowState == FormWindowState.Normal)
            {
                int lParam = m.LParam.ToInt32();
                var pt = PointToClient(new Point((short)(lParam & 0xFFFF), (short)((lParam >> 16) & 0xFFFF)));
                bool left = pt.X < RESIZE_BORDER;
                bool right = pt.X >= ClientSize.Width - RESIZE_BORDER;
                bool top = pt.Y < RESIZE_BORDER;
                bool bottom = pt.Y >= ClientSize.Height - RESIZE_BORDER;

                if (top && left) { m.Result = (IntPtr)HTTOPLEFT; return; }
                if (top && right) { m.Result = (IntPtr)HTTOPRIGHT; return; }
                if (bottom && left) { m.Result = (IntPtr)HTBOTTOMLEFT; return; }
                if (bottom && right) { m.Result = (IntPtr)HTBOTTOMRIGHT; return; }
                if (left) { m.Result = (IntPtr)HTLEFT; return; }
                if (right) { m.Result = (IntPtr)HTRIGHT; return; }
                if (top) { m.Result = (IntPtr)HTTOP; return; }
                if (bottom) { m.Result = (IntPtr)HTBOTTOM; return; }
            }
            base.WndProc(ref m);
        }

        private void HandleWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string raw = e.WebMessageAsJson ?? "";
            var m = Regex.Match(raw, "\"action\"\\s*:\\s*\"([^\"]+)\"");
            if (!m.Success) return;
            string action = m.Groups[1].Value;

            if (action == "drag")
            {
                ReleaseCapture();
                SendMessage(Handle, WM_NCLBUTTONDOWN, HTCAPTION, 0);
            }
            else if (action == "minimize")
            {
                WindowState = FormWindowState.Minimized;
            }
            else if (action == "maximize")
            {
                WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
            }
            else if (action == "close")
            {
                Close();
            }
        }

        private static int FindAvailablePort(int preferred)
        {
            try
            {
                var l = new TcpListener(IPAddress.Loopback, preferred);
                l.Start();
                l.Stop();
                return preferred;
            }
            catch
            {
                var l2 = new TcpListener(IPAddress.Loopback, 0);
                l2.Start();
                int p = ((IPEndPoint)l2.LocalEndpoint).Port;
                l2.Stop();
                return p;
            }
        }

        private async Task<bool> StartBackendAsync()
        {
            string serverExe = Path.Combine(_baseDir, "pryst-server.exe");
            if (!File.Exists(serverExe))
            {
                MessageBox.Show("فایل موتور Rust یافت نشد:\n" + serverExe, "خطای اجرای PrySt", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return false;
            }

            _port = FindAvailablePort(3080);

            var psi = new ProcessStartInfo
            {
                FileName = serverExe,
                WorkingDirectory = _baseDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            psi.EnvironmentVariables["PORT"] = _port.ToString();
            psi.EnvironmentVariables["HOST"] = "127.0.0.1";
            psi.EnvironmentVariables["PRYST_DATA_DIR"] = _dataDir;

            string localFfmpeg = Path.Combine(_baseDir, "ffmpeg", "bin", "ffmpeg.exe");
            if (File.Exists(localFfmpeg))
            {
                psi.EnvironmentVariables["FFMPEG_PATH"] = localFfmpeg;
                string ffprobe = Path.Combine(Path.GetDirectoryName(localFfmpeg), "ffprobe.exe");
                if (File.Exists(ffprobe)) psi.EnvironmentVariables["FFPROBE_PATH"] = ffprobe;
            }

            try
            {
                _backendProcess = Process.Start(psi);
                ChildJobTracker.Attach(_backendProcess);
                _backendProcess.OutputDataReceived += (_, __) => { };
                _backendProcess.ErrorDataReceived += (_, __) => { };
                _backendProcess.BeginOutputReadLine();
                _backendProcess.BeginErrorReadLine();
            }
            catch (Exception ex)
            {
                MessageBox.Show("خطا در اجرای موتور Rust:\n" + ex.Message, "خطای اجرای PrySt", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return false;
            }

            string healthUrl = "http://127.0.0.1:" + _port + "/api/status";
            for (int i = 0; i < 40; i++)
            {
                if (_backendProcess.HasExited) break;
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(healthUrl);
                    req.Timeout = 300;
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    {
                        if (resp.StatusCode == HttpStatusCode.OK) return true;
                    }
                }
                catch { }
                await Task.Delay(120);
            }
            return false;
        }

        private async Task InitializeStudioAsync()
        {
            bool started = await StartBackendAsync();
            if (!started)
            {
                MessageBox.Show("موتور محلی PrySt راه‌اندازی نشد.", "خطا", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
                return;
            }

            try
            {
                string wv2Data = _isPortable
                    ? Path.Combine(_baseDir, "data", "webview2")
                    : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PrySt", "webview2");
                Directory.CreateDirectory(wv2Data);

                var env = await CoreWebView2Environment.CreateAsync(null, wv2Data);
                await _webView.EnsureCoreWebView2Async(env);
                _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
                _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                _webView.CoreWebView2.WebMessageReceived += HandleWebMessage;
                _webView.Source = new Uri("http://127.0.0.1:" + _port + "/");
                _webView.Visible = true;
                _splashLabel.Visible = false;
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "برای نمایش رابط کاربری نیاز به Microsoft Edge WebView2 Runtime است:\n" + ex.Message,
                    "خطای WebView2",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                Close();
            }
        }

        private void StopBackendTree()
        {
            if (_backendProcess == null) return;
            try
            {
                if (!_backendProcess.HasExited)
                {
                    var killer = Process.Start(new ProcessStartInfo
                    {
                        FileName = "taskkill",
                        Arguments = "/pid " + _backendProcess.Id + " /T /F",
                        UseShellExecute = false,
                        CreateNoWindow = true
                    });
                    if (killer != null) killer.WaitForExit(3000);
                }
            }
            catch { }
            finally
            {
                _backendProcess = null;
            }
        }
    }

    internal static class ChildJobTracker
    {
        private static readonly IntPtr JobHandle;

        static ChildJobTracker()
        {
            JobHandle = CreateJobObject(IntPtr.Zero, null);
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = 0x2000;
            int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(length);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                SetInformationJobObject(JobHandle, 9, ptr, (uint)length);
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
        }

        public static void Attach(Process proc)
        {
            try
            {
                if (JobHandle != IntPtr.Zero && proc != null && !proc.HasExited)
                {
                    AssignProcessToJobObject(JobHandle, proc.Handle);
                }
            }
            catch { }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll")]
        private static extern bool SetInformationJobObject(IntPtr hJob, int infoType, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll")]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }
    }
}
