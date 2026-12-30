using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("PrySt")]
[assembly: AssemblyProduct("PrySt Broadcast Studio")]
[assembly: AssemblyCompany("PrySt")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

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
        private readonly WebView2 _webView;
        private readonly Label _splashLabel;
        private Process _nodeProcess;
        private int _port;
        private string _baseDir;
        private string _dataDir;

        public MainForm()
        {
            _baseDir = AppDomain.CurrentDomain.BaseDirectory;
            _dataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "PrySt",
                "data"
            );
            Directory.CreateDirectory(_dataDir);

            Text = "PrySt • استودیو حرفه‌ای پخش زنده";
            BackColor = Color.FromArgb(13, 30, 46);
            StartPosition = FormStartPosition.CenterScreen;

            var area = Screen.PrimaryScreen.WorkingArea;
            Width = Math.Min(1380, Math.Max(960, area.Width - 60));
            Height = Math.Min(900, Math.Max(660, area.Height - 50));
            MinimumSize = new Size(880, 600);

            try
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch { }

            _splashLabel = new Label
            {
                Dock = DockStyle.Fill,
                Text = "در حال راه‌اندازی استودیو PrySt...",
                ForeColor = Color.FromArgb(226, 236, 247),
                BackColor = Color.FromArgb(13, 30, 46),
                Font = new Font("Tahoma", 12f, FontStyle.Bold),
                TextAlign = ContentAlignment.MiddleCenter
            };

            _webView = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.FromArgb(13, 30, 46),
                Visible = false
            };

            Controls.Add(_webView);
            Controls.Add(_splashLabel);

            Load += async (_, __) => await InitializeStudioAsync();
            FormClosing += (_, __) => StopBackendTree();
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

        private string ResolveNodeExe()
        {
            string bundled = Path.Combine(_baseDir, "runtime", "node.exe");
            if (File.Exists(bundled)) return bundled;

            string pf = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
            if (File.Exists(pf)) return pf;

            return "node.exe";
        }

        private string ResolveAppDir()
        {
            string packaged = Path.Combine(_baseDir, "app");
            if (File.Exists(Path.Combine(packaged, "server.js"))) return packaged;

            string devRoot = Path.GetFullPath(Path.Combine(_baseDir, "..", ".."));
            if (File.Exists(Path.Combine(devRoot, "server.js"))) return devRoot;

            return _baseDir;
        }

        private string ResolveBundledFfmpeg()
        {
            string localFfmpeg = Path.Combine(_baseDir, "ffmpeg", "bin", "ffmpeg.exe");
            if (File.Exists(localFfmpeg)) return localFfmpeg;
            return null;
        }

        private async Task<bool> StartBackendAsync()
        {
            string appDir = ResolveAppDir();
            string serverJs = Path.Combine(appDir, "server.js");
            if (!File.Exists(serverJs))
            {
                MessageBox.Show(
                    "فایل server.js در مسیر برنامه یافت نشد:\n" + serverJs,
                    "خطای اجرای PrySt",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return false;
            }

            _port = FindAvailablePort(3000);
            string nodeExe = ResolveNodeExe();

            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = "\"" + serverJs + "\"",
                WorkingDirectory = appDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            psi.EnvironmentVariables["PORT"] = _port.ToString();
            psi.EnvironmentVariables["HOST"] = "127.0.0.1";
            psi.EnvironmentVariables["PRYST_DATA_DIR"] = _dataDir;

            string bundledFfmpeg = ResolveBundledFfmpeg();
            if (!string.IsNullOrEmpty(bundledFfmpeg))
            {
                psi.EnvironmentVariables["FFMPEG_PATH"] = bundledFfmpeg;
                string ffprobe = Path.Combine(Path.GetDirectoryName(bundledFfmpeg), "ffprobe.exe");
                if (File.Exists(ffprobe)) psi.EnvironmentVariables["FFPROBE_PATH"] = ffprobe;
            }

            try
            {
                _nodeProcess = Process.Start(psi);
                ChildJobTracker.Attach(_nodeProcess);
                _nodeProcess.OutputDataReceived += (_, __) => { };
                _nodeProcess.ErrorDataReceived += (_, __) => { };
                _nodeProcess.BeginOutputReadLine();
                _nodeProcess.BeginErrorReadLine();
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "خطا در اجرای موتور Node.js:\n" + ex.Message,
                    "خطای اجرای PrySt",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return false;
            }

            string healthUrl = "http://127.0.0.1:" + _port + "/api/status";
            for (int i = 0; i < 45; i++)
            {
                if (_nodeProcess.HasExited) break;
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(healthUrl);
                    req.Timeout = 400;
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    {
                        if (resp.StatusCode == HttpStatusCode.OK) return true;
                    }
                }
                catch { }
                await Task.Delay(250);
            }

            return false;
        }

        private async Task InitializeStudioAsync()
        {
            bool started = await StartBackendAsync();
            if (!started)
            {
                MessageBox.Show(
                    "سرور محلی PrySt راه‌اندازی نشد.",
                    "خطا",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                Close();
                return;
            }

            string url = "http://127.0.0.1:" + _port + "/";

            try
            {
                string wv2UserData = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "PrySt",
                    "webview2"
                );
                Directory.CreateDirectory(wv2UserData);

                var env = await CoreWebView2Environment.CreateAsync(null, wv2UserData);
                await _webView.EnsureCoreWebView2Async(env);

                _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
                _webView.CoreWebView2.Settings.IsZoomControlEnabled = true;

                _webView.CoreWebView2.NewWindowRequested += (s, e) =>
                {
                    try
                    {
                        if (!string.IsNullOrEmpty(e.Uri) && !e.Uri.StartsWith("http://127.0.0.1:" + _port))
                        {
                            e.Handled = true;
                            Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true });
                        }
                    }
                    catch { }
                };

                _webView.NavigationCompleted += (_, __) =>
                {
                    _webView.Visible = true;
                    _splashLabel.Visible = false;
                };

                _webView.Source = new Uri(url);
            }
            catch
            {
                // Fallback if WebView2 runtime is absent on an un-updated system
                try
                {
                    Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                }
                catch { }
                _splashLabel.Text = "PrySt روی آدرس زیر در مرورگر باز شد:\n" + url + "\n\nتا زمان باز بودن این پنجره، سرور فعال می‌ماند.";
            }
        }

        private void StopBackendTree()
        {
            try
            {
                if (_nodeProcess != null && !_nodeProcess.HasExited)
                {
                    var killer = new ProcessStartInfo
                    {
                        FileName = "taskkill.exe",
                        Arguments = "/PID " + _nodeProcess.Id + " /T /F",
                        UseShellExecute = false,
                        CreateNoWindow = true
                    };
                    var kp = Process.Start(killer);
                    if (kp != null) kp.WaitForExit(3000);
                }
            }
            catch { }
        }
    }

    internal static class ChildJobTracker
    {
        private static IntPtr _jobHandle = IntPtr.Zero;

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

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll")]
        private static extern bool SetInformationJobObject(IntPtr hJob, int infoType, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        public static void Attach(Process proc)
        {
            try
            {
                if (_jobHandle == IntPtr.Zero)
                {
                    _jobHandle = CreateJobObject(IntPtr.Zero, null);
                    var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                    info.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                    int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
                    IntPtr ptr = Marshal.AllocHGlobal(length);
                    try
                    {
                        Marshal.StructureToPtr(info, ptr, false);
                        SetInformationJobObject(_jobHandle, 9, ptr, (uint)length);
                    }
                    finally
                    {
                        Marshal.FreeHGlobal(ptr);
                    }
                }
                if (_jobHandle != IntPtr.Zero && proc != null && !proc.HasExited)
                {
                    AssignProcessToJobObject(_jobHandle, proc.Handle);
                }
            }
            catch { }
        }
    }
}
