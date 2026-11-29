using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Windows.Forms;

namespace AutosubscriberLoader
{
    internal sealed class LoaderForm : Form
    {
        private readonly string donePath;
        private readonly string readyPath;
        private readonly string closedPath;
        private readonly int parentProcessId;
        private readonly DateTime startedAt = DateTime.UtcNow;
        private readonly Timer timer;
        private readonly Image logo;
        private readonly Font titleFont = new Font("Segoe UI", 24, FontStyle.Bold);
        private readonly Font statusFont = new Font("Segoe UI", 12, FontStyle.Regular);
        private readonly Font detailFont = new Font("Segoe UI", 9, FontStyle.Regular);
        private double progress = 0.02;
        private bool extractionComplete;

        public LoaderForm(string donePath, string readyPath, string closedPath, string logoPath, int parentProcessId)
        {
            this.donePath = donePath;
            this.readyPath = readyPath;
            this.closedPath = closedPath;
            this.parentProcessId = parentProcessId;
            logo = Image.FromFile(logoPath);

            ClientSize = new Size(560, 260);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            BackColor = Color.FromArgb(17, 20, 26);
            DoubleBuffered = true;

            timer = new Timer();
            timer.Interval = 30;
            timer.Tick += UpdateProgress;
            timer.Start();
        }

        protected override CreateParams CreateParams
        {
            get
            {
                const int dropShadow = 0x00020000;
                CreateParams parameters = base.CreateParams;
                parameters.ClassStyle |= dropShadow;
                return parameters;
            }
        }

        protected override void OnPaint(PaintEventArgs eventArgs)
        {
            base.OnPaint(eventArgs);
            Graphics graphics = eventArgs.Graphics;
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            graphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;

            using (SolidBrush accent = new SolidBrush(Color.FromArgb(255, 29, 42)))
            using (SolidBrush text = new SolidBrush(Color.FromArgb(242, 244, 247)))
            using (SolidBrush muted = new SolidBrush(Color.FromArgb(142, 155, 176)))
            using (SolidBrush track = new SolidBrush(Color.FromArgb(48, 55, 67)))
            {
                graphics.DrawImage(logo, new Rectangle(34, 54, 132, 132));
                graphics.DrawString("AUTOSUBSCRIBER", titleFont, text, 192, 68);
                graphics.DrawString(extractionComplete ? "Opening application..." : "Starting application...", statusFont, text, 194, 119);
                graphics.DrawString(extractionComplete ? "Startup complete" : "Preparing automation components", detailFont, muted, 194, 151);

                graphics.FillRectangle(track, 194, 184, 304, 6);
                int progressWidth = Math.Max(2, (int)Math.Round(304 * progress));
                graphics.FillRectangle(accent, 194, 184, progressWidth, 6);
                graphics.FillRectangle(accent, 0, 256, 560, 4);
            }
        }

        private void UpdateProgress(object sender, EventArgs eventArgs)
        {
            if (!ParentIsRunning())
            {
                Close();
                return;
            }

            extractionComplete = File.Exists(donePath);
            if (File.Exists(readyPath))
            {
                progress = 1.0;
                Invalidate();
                Close();
                return;
            }
            else if (extractionComplete)
            {
                progress += (0.985 - progress) * 0.08;
            }
            else
            {
                double elapsedSeconds = (DateTime.UtcNow - startedAt).TotalSeconds;
                double target = Math.Min(0.92, 0.05 + (elapsedSeconds / 18.0) * 0.87);
                progress += (target - progress) * 0.1;
            }

            Invalidate();
        }

        private bool ParentIsRunning()
        {
            try
            {
                Process parent = Process.GetProcessById(parentProcessId);
                return !parent.HasExited;
            }
            catch
            {
                return false;
            }
        }

        protected override void OnFormClosed(FormClosedEventArgs eventArgs)
        {
            timer.Stop();
            try { File.WriteAllText(closedPath, "closed"); } catch { }
            logo.Dispose();
            titleFont.Dispose();
            statusFont.Dispose();
            detailFont.Dispose();
            timer.Dispose();
            base.OnFormClosed(eventArgs);
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main(string[] arguments)
        {
            if (arguments.Length == 5 && arguments[0] == "--browser-host")
            {
                long ownerHandle;
                int browserParentProcessId;
                if (!long.TryParse(arguments[1], out ownerHandle) ||
                    !int.TryParse(arguments[3], out browserParentProcessId)) return;
                BrowserHostForm.EnableDpiAwareness();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new BrowserHostForm(new IntPtr(ownerHandle), arguments[2], browserParentProcessId, arguments[4] == "headless"));
                return;
            }
            if (arguments.Length != 5) return;

            int parentProcessId;
            if (!int.TryParse(arguments[4], out parentProcessId)) return;

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new LoaderForm(arguments[0], arguments[1], arguments[2], arguments[3], parentProcessId));
        }
    }
}
