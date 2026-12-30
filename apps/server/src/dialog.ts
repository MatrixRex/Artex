/** Windows file and folder dialogs for the app window, which can't show its own (a browser page can't give paths).
 * Run through PowerShell's System.Windows.Forms; PowerShell 7 shows the modern folder picker, Windows PowerShell the
 * older one. One dialog at a time: asking again while one is open brings it to the front (it can end up behind the app
 * window), and one whose window is gone is ended.
 */
import { spawn } from 'node:child_process'
import path from 'node:path'

export interface DialogRequest {
  kind: 'folder' | 'open' | 'save'
  title?: string
  /** Start here (a folder). */
  initial?: string
  /** open / save: e.g. "Artex project (*.artex)|*.artex". */
  filter?: string
  /** save: the suggested file name. */
  name?: string
}

/** The PowerShell process showing the open dialog. */
let open: ReturnType<typeof spawn> | null = null

const q = (s: string) => `'${s.replace(/'/g, "''")}'`

function script(r: DialogRequest) {
  const title = q(r.title ?? '')
  const initial = q(r.initial ?? '')
  const filter = q(r.filter ?? 'All files (*.*)|*.*')
  const show = (d: string) => `if (${d}.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { $out = ${d}`
  const body =
    r.kind === 'folder'
      ? `$d = New-Object System.Windows.Forms.FolderBrowserDialog
         $d.Description = ${title}; $d.ShowNewFolderButton = $true
         if ($d | Get-Member -Name UseDescriptionForTitle) { $d.UseDescriptionForTitle = $true }
         if (${initial}) { $d.SelectedPath = ${initial} }
         ${show('$d')}.SelectedPath }`
      : `$d = New-Object System.Windows.Forms.${r.kind === 'open' ? 'OpenFileDialog' : 'SaveFileDialog'}
         $d.Title = ${title}; $d.Filter = ${filter}
         if (${initial}) { $d.InitialDirectory = ${initial} }
         ${r.kind === 'save' ? `$d.FileName = ${q(r.name ?? '')}; $d.OverwritePrompt = $true` : '$d.CheckFileExists = $true'}
         ${show('$d')}.FileName }`
  // A hidden topmost owner puts the dialog in front of the app window; its taskbar button (named after the dialog)
  // finds it again if it falls behind.
  return `$ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $owner = New-Object System.Windows.Forms.Form
    $owner.Text = ${title}; $owner.ShowInTaskbar = $true; $owner.Opacity = 0; $owner.StartPosition = 'CenterScreen'
    $owner.Show(); $owner.TopMost = $true; $owner.Activate()
    $out = ''
    ${body}
    $owner.Close()
    [Console]::Out.Write($out)`
}

function run(exe: string, code: string, track = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const enc = Buffer.from(code, 'utf16le').toString('base64')
    const ps = spawn(exe, ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { windowsHide: true })
    if (track) open = ps
    let out = ''
    let err = ''
    ps.stdout.on('data', (d) => (out += d))
    ps.stderr.on('data', (d) => (err += d))
    ps.on('error', reject)
    ps.on('close', (code) => {
      if (open === ps) open = null
      code === 0 ? resolve(out.trim()) : reject(new Error(err.trim() || `The dialog failed (${code})`))
    })
  })
}

const powershell = (code: string, track = false) =>
  run('pwsh', code, track).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? run('powershell', code, track) : Promise.reject(e)))

/** Put the visible windows of a process in front; false when it has none. */
async function toFront(pid: number) {
  const code = `Add-Type @'
using System; using System.Runtime.InteropServices;
public class Front {
  public delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(Each e, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int ht, uint f);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  public static int Raise(uint id) {
    int n = 0;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == id && IsWindowVisible(h)) { ShowWindow(h, 9); SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x43); SetForegroundWindow(h); n++; }
      return true;
    }, IntPtr.Zero);
    return n;
  }
}
'@
    [Console]::Out.Write([Front]::Raise(${pid}))`
  return Number(await powershell(code).catch(() => '0')) > 0
}

/** Show a dialog; the chosen path, or null when cancelled. The desktop app shows its own (Electron's, on every
 *  platform); this is for the app in a browser tab. */
export async function showDialog(r: DialogRequest): Promise<string | null> {
  if (process.platform !== 'win32') throw new Error('File dialogs in a browser tab are only available on Windows: use the Artex app or type the path instead')
  if (open) {
    const pid = open.pid
    if (pid && (await toFront(pid))) throw new Error('A file dialog is already open: it is in front now')
    // Its window is gone: end it and show this one.
    open?.kill()
    open = null
  }
  return (await powershell(script(r), true)) || null
}

/** Show a folder (or a file in it) in Explorer, Finder or the Linux file manager. */
export function reveal(target: string, select = false) {
  const [exe, args] =
    process.platform === 'win32'
      ? ['explorer.exe', select ? [`/select,${target}`] : [target]]
      : process.platform === 'darwin'
        ? ['open', select ? ['-R', target] : [target]]
        : ['xdg-open', [select ? path.dirname(target) : target]]
  spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false }).on('error', () => {}).unref()
}
