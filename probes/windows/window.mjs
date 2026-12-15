import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';

// Match the target locally. No window titles, unrelated paths or process lists are returned.
export async function verifyWindow(folder) {
    if (process.platform !== 'win32') return 'unverified-platform';
    const probe = [
        '$ErrorActionPreference = "Stop"',
        '$expected = $env:STCA_EXPECTED_FOLDER.TrimEnd("\\")',
        '$shell = New-Object -ComObject Shell.Application',
        'for ($n=0; $n -lt 24; $n++) {',
        '  foreach ($win in $shell.Windows()) {',
        '    try {',
        '      $p = $win.Document.Folder.Self.Path',
        '      if ($p -and $p.TrimEnd("\\").Equals($expected, [System.StringComparison]::OrdinalIgnoreCase)) { exit 0 }',
        '    } catch {}',
        '    try {',
        '      $u = $win.LocationURL',
        '      if ($u) {',
        '        $lp = ([Uri]$u).LocalPath.TrimEnd("\\")',
        '        if ($lp.Equals($expected, [System.StringComparison]::OrdinalIgnoreCase)) { exit 0 }',
        '      }',
        '    } catch {}',
        '  }',
        '  Start-Sleep -Milliseconds 250',
        '}',
        'exit 2',
    ].join('\n');
    try {
        const ps = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        await promisify(execFile)(ps, ['-NoProfile', '-NonInteractive', '-Command', probe], {
            timeout:10000, windowsHide:true, shell:false,
            env: { ...process.env, STCA_EXPECTED_FOLDER:folder },
        });
        return 'window-confirmed';
    } catch {
        return 'needs-visual-check';
    }
}
