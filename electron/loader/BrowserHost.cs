using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace AutosubscriberLoader
{
    internal sealed class BrowserHostForm : Form
    {
        private const int GwlExStyle = -20;
        private const int GwlpHwndParent = -8;
        private const int WsExToolWindow = 0x00000080;
        private const int WsExAppWindow = 0x00040000;
        private const int WsExNoActivate = 0x08000000;
        private const int SwShowNoActivate = 4;
        private const int SwHide = 0;
        private const uint SwpNoZOrder = 0x0004;
        private const uint SwpNoActivate = 0x0010;
        private const uint SwpFrameChanged = 0x0020;
        private const uint DwmTnpRectDestination = 0x00000001;
        private const uint DwmTnpVisible = 0x00000008;
        private const uint DwmTnpSourceClientAreaOnly = 0x00000010;

        private readonly IntPtr ownerHandle;
        private readonly string token;
        private readonly int parentProcessId;
        private readonly bool headless;
        private readonly System.Windows.Forms.Timer scanTimer;
        private readonly Dictionary<IntPtr, IntPtr> thumbnails = new Dictionary<IntPtr, IntPtr>();
        private readonly Dictionary<IntPtr, Size> sourceSizes = new Dictionary<IntPtr, Size>();
        private readonly Dictionary<IntPtr, int> windowOrder = new Dictionary<IntPtr, int>();
        private readonly HashSet<int> browserPids = new HashSet<int>();
        private readonly HashSet<IntPtr> failedThumbnails = new HashSet<IntPtr>();
        private List<IntPtr> windows = new List<IntPtr>();
        private DateTime nextPidScan = DateTime.MinValue;
        private int nextWindowOrder;
        private int previewScroll;
        private bool hostVisible;
        private bool pidScanInProgress;

        [StructLayout(LayoutKind.Sequential)]
        private struct NativeRect
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ThumbnailProperties
        {
            public uint Flags;
            public NativeRect Destination;
            public NativeRect Source;
            public byte Opacity;
            [MarshalAs(UnmanagedType.Bool)] public bool Visible;
            [MarshalAs(UnmanagedType.Bool)] public bool SourceClientAreaOnly;
        }

        private delegate bool EnumWindowsCallback(IntPtr hwnd, IntPtr parameter);

        [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsCallback callback, IntPtr parameter);
        [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int capacity);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr64(IntPtr hwnd, int index);
        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] private static extern IntPtr SetWindowLongPtr64(IntPtr hwnd, int index, IntPtr value);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong32(IntPtr hwnd, int index);
        [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] private static extern int SetWindowLong32(IntPtr hwnd, int index, int value);
        [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int command);
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out NativeRect rect);
        [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr hwnd, out NativeRect rect);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
        [DllImport("dwmapi.dll")] private static extern int DwmRegisterThumbnail(IntPtr destination, IntPtr source, out IntPtr thumbnail);
        [DllImport("dwmapi.dll")] private static extern int DwmUnregisterThumbnail(IntPtr thumbnail);
        [DllImport("dwmapi.dll")] private static extern int DwmUpdateThumbnailProperties(IntPtr thumbnail, ref ThumbnailProperties properties);

        private static long WindowStyle(IntPtr hwnd, int index)
        {
            return IntPtr.Size == 8 ? GetWindowLongPtr64(hwnd, index).ToInt64() : GetWindowLong32(hwnd, index);
        }

        private static void SetWindowStyle(IntPtr hwnd, int index, long value)
        {
            if (IntPtr.Size == 8) SetWindowLongPtr64(hwnd, index, new IntPtr(value));
            else SetWindowLong32(hwnd, index, unchecked((int)value));
        }

        public BrowserHostForm(IntPtr ownerHandle, string token, int parentProcessId, bool headless)
        {
            this.ownerHandle = ownerHandle;
            this.token = token;
            this.parentProcessId = parentProcessId;
            this.headless = headless;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            ShowIcon = false;
            StartPosition = FormStartPosition.Manual;
            Bounds = new Rectangle(-32000, -32000, 1, 1);
            BackColor = Color.FromArgb(11, 14, 20);
            DoubleBuffered = true;
            if (headless) Opacity = 0;
            scanTimer = new System.Windows.Forms.Timer();
            scanTimer.Interval = 150;
            scanTimer.Tick += Scan;
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams parameters = base.CreateParams;
                parameters.ExStyle |= WsExToolWindow | WsExNoActivate;
                parameters.ExStyle &= ~WsExAppWindow;
                return parameters;
            }
        }

        protected override void OnShown(EventArgs eventArgs)
        {
            base.OnShown(eventArgs);
            if (ownerHandle != IntPtr.Zero) SetWindowStyle(Handle, GwlpHwndParent, ownerHandle.ToInt64());
            if (headless) Hide();
            else
            {
                Thread reader = new Thread(ReadCommands);
                reader.IsBackground = true;
                reader.Start();
            }
            scanTimer.Start();
            Console.WriteLine("READY");
            Console.Out.Flush();
        }

        private void ReadCommands()
        {
            try
            {
                string line;
                while ((line = Console.ReadLine()) != null)
                {
                    string command = line;
                    if (IsDisposed || !IsHandleCreated) break;
                    BeginInvoke((Action)(() => ApplyCommand(command)));
                }
            }
            catch { }
        }

        private void ApplyCommand(string command)
        {
            if (command == "HIDE")
            {
                hostVisible = false;
                Hide();
                return;
            }
            string[] parts = command.Split(' ');
            int x, y, width, height;
            if (parts.Length != 5 || parts[0] != "RECT" ||
                !int.TryParse(parts[1], out x) || !int.TryParse(parts[2], out y) ||
                !int.TryParse(parts[3], out width) || !int.TryParse(parts[4], out height)) return;
            if (width < 1 || height < 1) return;
            SetBounds(x, y, width, height);
            hostVisible = true;
            Show();
            UpdateThumbnails();
        }

        private bool ParentIsRunning()
        {
            try { return !Process.GetProcessById(parentProcessId).HasExited && IsWindow(ownerHandle); }
            catch { return false; }
        }

        private void RefreshBrowserPids()
        {
            if (pidScanInProgress || DateTime.UtcNow < nextPidScan) return;
            pidScanInProgress = true;
            nextPidScan = DateTime.UtcNow.AddMilliseconds(browserPids.Count == 0 ? 500 : 2000);
            ThreadPool.QueueUserWorkItem(_ =>
            {
                HashSet<int> roots = new HashSet<int>();
                try
                {
                    Dictionary<int, int> parents = new Dictionary<int, int>();
                    using (ManagementObjectSearcher searcher = new ManagementObjectSearcher(
                        "SELECT ProcessId, ParentProcessId, CommandLine FROM Win32_Process WHERE Name = 'chrome.exe'"))
                    using (ManagementObjectCollection processes = searcher.Get())
                    {
                        foreach (ManagementObject process in processes)
                        {
                            int pid = Convert.ToInt32(process["ProcessId"]);
                            parents[pid] = Convert.ToInt32(process["ParentProcessId"]);
                            string command = process["CommandLine"] as string ?? "";
                            if (command.Contains(token)) roots.Add(pid);
                        }
                    }
                    bool changed;
                    do
                    {
                        changed = false;
                        foreach (KeyValuePair<int, int> process in parents)
                        {
                            if (roots.Contains(process.Value) && roots.Add(process.Key)) changed = true;
                        }
                    } while (changed);
                }
                catch (Exception error)
                {
                    Console.Error.WriteLine("Chrome window discovery failed: " + error.Message);
                }
                if (IsDisposed || !IsHandleCreated) return;
                try { BeginInvoke((Action)(() =>
                {
                    browserPids.Clear();
                    foreach (int pid in roots) browserPids.Add(pid);
                    pidScanInProgress = false;
                })); }
                catch (InvalidOperationException) { }
            });
        }

        private List<IntPtr> FindWindows()
        {
            List<IntPtr> found = new List<IntPtr>();
            if (browserPids.Count == 0) return found;
            EnumWindows((hwnd, _) =>
            {
                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                if (!browserPids.Contains(unchecked((int)pid))) return true;
                StringBuilder name = new StringBuilder(64);
                GetClassName(hwnd, name, name.Capacity);
                if (!name.ToString().StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal)) return true;
                StringBuilder title = new StringBuilder(256);
                GetWindowText(hwnd, title, title.Capacity);
                if (title.Length == 0 || !IsWindowVisible(hwnd)) return true;
                found.Add(hwnd);
                return true;
            }, IntPtr.Zero);
            return found;
        }

        private static bool ContainWindow(IntPtr hwnd, bool hide, int width, int height)
        {
            long current = WindowStyle(hwnd, GwlExStyle);
            long desired = (current & ~WsExAppWindow) | WsExToolWindow | WsExNoActivate;
            bool styleChanged = current != desired;
            if (styleChanged) SetWindowStyle(hwnd, GwlExStyle, desired);
            bool visible = IsWindowVisible(hwnd);
            if (hide && visible) ShowWindow(hwnd, SwHide);
            else if (!hide && !visible) ShowWindow(hwnd, SwShowNoActivate);
            NativeRect rect;
            bool hasRect = GetWindowRect(hwnd, out rect);
            width = hide ? 1 : width;
            height = hide ? 1 : height;
            if (styleChanged || !hasRect || rect.Left > -30000 || rect.Top > -30000 ||
                Math.Abs(rect.Right - rect.Left - width) > 10 ||
                Math.Abs(rect.Bottom - rect.Top - height) > 10)
            {
                SetWindowPos(hwnd, IntPtr.Zero, -32000, -32000, width, height,
                    SwpNoZOrder | SwpNoActivate | (styleChanged ? SwpFrameChanged : 0));
                return true;
            }
            return false;
        }

        private Rectangle PrimaryDestination()
        {
            int sidebar = SidebarWidth();
            return new Rectangle(sidebar + 8, 8,
                Math.Max(1, ClientSize.Width - sidebar - 16),
                Math.Max(1, ClientSize.Height - 16));
        }

        private static Size BrowserSourceSize(IntPtr hwnd, Rectangle destination)
        {
            double scale = Math.Max(1.4, 1280.0 / destination.Width);
            scale = Math.Min(scale, Math.Min(2400.0 / destination.Width, 2400.0 / destination.Height));
            NativeRect window;
            NativeRect client;
            int nonClientWidth = 0;
            int nonClientHeight = 0;
            if (GetWindowRect(hwnd, out window) && GetClientRect(hwnd, out client))
            {
                nonClientWidth = Math.Max(0, window.Right - window.Left - (client.Right - client.Left));
                nonClientHeight = Math.Max(0, window.Bottom - window.Top - (client.Bottom - client.Top));
            }
            return new Size(
                Math.Max(1, (int)Math.Round(destination.Width * scale) + nonClientWidth),
                Math.Max(1, (int)Math.Round(destination.Height * scale) + nonClientHeight));
        }

        private static Rectangle FitThumbnail(IntPtr hwnd, Rectangle destination)
        {
            NativeRect source;
            if (!GetClientRect(hwnd, out source)) return destination;
            int sourceWidth = source.Right - source.Left;
            int sourceHeight = source.Bottom - source.Top;
            if (sourceWidth < 1 || sourceHeight < 1) return destination;
            double scale = Math.Min(destination.Width / (double)sourceWidth,
                destination.Height / (double)sourceHeight);
            int width = Math.Max(1, Math.Min(destination.Width, (int)Math.Round(sourceWidth * scale)));
            int height = Math.Max(1, Math.Min(destination.Height, (int)Math.Round(sourceHeight * scale)));
            return new Rectangle(destination.X + (destination.Width - width) / 2,
                destination.Y + (destination.Height - height) / 2, width, height);
        }

        private void Scan(object sender, EventArgs eventArgs)
        {
            if (!ParentIsRunning()) { Close(); return; }
            RefreshBrowserPids();
            List<IntPtr> found = FindWindows();
            if (headless)
            {
                foreach (IntPtr hwnd in found) ContainWindow(hwnd, true, 1, 1);
                return;
            }

            foreach (IntPtr hwnd in found)
            {
                if (!windowOrder.ContainsKey(hwnd)) windowOrder.Add(hwnd, nextWindowOrder++);
            }
            found.Sort((left, right) => windowOrder[left].CompareTo(windowOrder[right]));
            HashSet<IntPtr> current = new HashSet<IntPtr>(found);
            foreach (IntPtr hwnd in new List<IntPtr>(windowOrder.Keys))
            {
                if (!current.Contains(hwnd)) windowOrder.Remove(hwnd);
            }
            foreach (IntPtr hwnd in new List<IntPtr>(thumbnails.Keys))
            {
                if (!current.Contains(hwnd))
                {
                    DwmUnregisterThumbnail(thumbnails[hwnd]);
                    thumbnails.Remove(hwnd);
                    failedThumbnails.Remove(hwnd);
                }
            }
            bool windowsChanged = found.Count != windows.Count;
            if (!windowsChanged)
            {
                for (int index = 0; index < found.Count; index++)
                {
                    if (found[index] != windows[index]) { windowsChanged = true; break; }
                }
            }
            windows = found;
            bool sourceResized = false;
            Rectangle primaryDestination = PrimaryDestination();
            foreach (IntPtr hwnd in found)
            {
                Size sourceSize = BrowserSourceSize(hwnd, primaryDestination);
                sourceResized |= ContainWindow(hwnd, false, sourceSize.Width, sourceSize.Height);
            }
            bool clientSizeChanged = false;
            foreach (IntPtr hwnd in found)
            {
                NativeRect client;
                if (!GetClientRect(hwnd, out client)) continue;
                Size size = new Size(client.Right - client.Left, client.Bottom - client.Top);
                Size previous;
                if (!sourceSizes.TryGetValue(hwnd, out previous) || previous != size)
                {
                    sourceSizes[hwnd] = size;
                    clientSizeChanged = true;
                }
            }
            foreach (IntPtr hwnd in new List<IntPtr>(sourceSizes.Keys))
            {
                if (!current.Contains(hwnd)) sourceSizes.Remove(hwnd);
            }
            previewScroll = Math.Min(previewScroll,
                Math.Max(0, (windows.Count - 1) * 155 - ClientSize.Height + 16));
            if (hostVisible && (windowsChanged || sourceResized || clientSizeChanged || failedThumbnails.Count != 0))
                UpdateThumbnails();
            if (windowsChanged) Invalidate();
        }

        private void UpdateThumbnails()
        {
            int sidebar = SidebarWidth();
            for (int index = 0; index < windows.Count; index++)
            {
                IntPtr hwnd = windows[index];
                IntPtr thumbnail;
                if (!thumbnails.TryGetValue(hwnd, out thumbnail))
                {
                    int result = DwmRegisterThumbnail(Handle, hwnd, out thumbnail);
                    if (result != 0)
                    {
                        if (failedThumbnails.Add(hwnd))
                            Console.Error.WriteLine("Chrome thumbnail registration failed: 0x" + result.ToString("X8"));
                        continue;
                    }
                    failedThumbnails.Remove(hwnd);
                    thumbnails.Add(hwnd, thumbnail);
                    Console.WriteLine("THUMBNAIL " + hwnd);
                }
                Rectangle destination;
                if (index == 0)
                    destination = PrimaryDestination();
                else
                    destination = new Rectangle(8, 30 + (index - 1) * 155 - previewScroll, Math.Max(1, sidebar - 16), 125);
                destination = FitThumbnail(hwnd, destination);
                ThumbnailProperties properties = new ThumbnailProperties();
                properties.Flags = DwmTnpRectDestination | DwmTnpVisible | DwmTnpSourceClientAreaOnly;
                properties.Destination = new NativeRect {
                    Left = destination.Left, Top = destination.Top,
                    Right = destination.Right, Bottom = destination.Bottom
                };
                properties.Visible = destination.Top >= 0 && destination.Bottom <= ClientSize.Height && destination.Width > 0;
                DwmUpdateThumbnailProperties(thumbnail, ref properties);
            }
        }

        private int SidebarWidth()
        {
            return windows.Count > 1 ? Math.Min(195, Math.Max(135, ClientSize.Width / 3)) : 0;
        }

        protected override void OnMouseWheel(MouseEventArgs eventArgs)
        {
            base.OnMouseWheel(eventArgs);
            if (windows.Count < 3 || eventArgs.X > SidebarWidth()) return;
            int maximum = Math.Max(0, (windows.Count - 1) * 155 - ClientSize.Height + 16);
            previewScroll = Math.Max(0, Math.Min(maximum, previewScroll - Math.Sign(eventArgs.Delta) * 80));
            UpdateThumbnails();
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs eventArgs)
        {
            base.OnPaint(eventArgs);
            if (windows.Count > 1)
            {
                using (Brush brush = new SolidBrush(Color.FromArgb(170, 182, 198)))
                using (Font font = new Font("Segoe UI", 9))
                {
                    for (int index = 1; index < windows.Count; index++)
                    {
                        int y = 8 + (index - 1) * 155 - previewScroll;
                        if (y >= 0 && y + 147 <= ClientSize.Height)
                            eventArgs.Graphics.DrawString("Window " + (index + 1), font, brush, 10, y);
                    }
                }
            }
            if (windows.Count != 0) return;
            using (Brush brush = new SolidBrush(Color.FromArgb(132, 145, 163)))
            using (Font font = new Font("Segoe UI", 11))
            {
                StringFormat format = new StringFormat();
                format.Alignment = StringAlignment.Center;
                format.LineAlignment = StringAlignment.Center;
                eventArgs.Graphics.DrawString("Waiting for Chrome", font, brush, ClientRectangle, format);
                format.Dispose();
            }
        }

        protected override void OnFormClosed(FormClosedEventArgs eventArgs)
        {
            scanTimer.Stop();
            foreach (IntPtr thumbnail in thumbnails.Values) DwmUnregisterThumbnail(thumbnail);
            thumbnails.Clear();
            scanTimer.Dispose();
            base.OnFormClosed(eventArgs);
        }

        public static void EnableDpiAwareness()
        {
            try { SetProcessDPIAware(); } catch { }
        }
    }
}
