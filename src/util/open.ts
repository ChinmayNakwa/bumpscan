import { spawn } from 'node:child_process';

export interface OpenCommand {
  cmd: string;
  args: string[];
  /** Windows only: pass args to cmd.exe untouched (we quote them ourselves). */
  verbatim?: boolean;
}

/** Pure: the command that opens `file` in the default browser on `platform`. */
export function openCommand(platform: NodeJS.Platform, file: string): OpenCommand {
  if (platform === 'win32') {
    // `start` treats the first quoted argument as a window title, so an empty title is required.
    const q = `"${file.replace(/"/g, '')}"`;
    return { cmd: 'cmd', args: ['/c', 'start', '""', q], verbatim: true };
  }
  if (platform === 'darwin') return { cmd: 'open', args: [file] };
  return { cmd: 'xdg-open', args: [file] };
}

/** Opens the file in the default browser, detached. Never throws; reports failures through `log`. */
export function openReport(file: string | undefined, log: (m: string) => void, platform: NodeJS.Platform = process.platform): void {
  if (!file) return;
  const c = openCommand(platform, file);
  try {
    const child = spawn(c.cmd, c.args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: c.verbatim, windowsHide: true });
    child.on('error', (e) => log(`could not open the report: ${e.message}`));
    child.unref();
  } catch (e) {
    log(`could not open the report: ${(e as Error).message}`);
  }
}
