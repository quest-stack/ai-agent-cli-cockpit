import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

const jobApi = String.raw`
Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class CockpitSessionJob {
  private const int ExtendedLimitInformation = 9;
  private const int AlreadyExists = 183;
  private const uint JobAssignProcess = 0x0001;
  private const uint KillOnJobClose = 0x2000;

  [StructLayout(LayoutKind.Sequential)]
  private struct BasicLimits {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass, SchedulingClass;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct IoCounters {
    public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
    public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct ExtendedLimits {
    public BasicLimits BasicLimitInformation;
    public IoCounters IoInfo;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  private static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  private static extern IntPtr OpenJobObjectW(uint access, bool inherit, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool TerminateJobObject(IntPtr job, uint exitCode);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimits info, uint size);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")]
  private static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")]
  public static extern bool CloseHandle(IntPtr handle);

  public static IntPtr Create(string name) {
    IntPtr job = CreateJobObjectW(IntPtr.Zero, name);
    int error = Marshal.GetLastWin32Error();
    if (job == IntPtr.Zero) throw new Win32Exception(error);
    if (error == AlreadyExists) {
      CloseHandle(job);
      throw new Win32Exception(error);
    }
    return job;
  }

  public static void Assign(string name) {
    IntPtr job = OpenJobObjectW(JobAssignProcess, false, name);
    if (job == IntPtr.Zero) throw new Win32Exception();
    try {
      if (!AssignProcessToJobObject(job, GetCurrentProcess())) throw new Win32Exception();
    } finally {
      CloseHandle(job);
    }
  }

  public static void EnableKillOnShellExit() {
    IntPtr job = Create(null);
    try {
      var limits = new ExtendedLimits();
      limits.BasicLimitInformation.LimitFlags = KillOnJobClose;
      if (!SetInformationJobObject(job, ExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits)))) {
        throw new Win32Exception();
      }
      if (!AssignProcessToJobObject(job, GetCurrentProcess())) throw new Win32Exception();
    } catch {
      CloseHandle(job);
      throw;
    }
    // The shell holds this non-inheritable handle until it exits.
  }

  public static void Stop(IntPtr job) {
    if (!TerminateJobObject(job, 1)) throw new Win32Exception();
  }
}
'@
`;

// Reproduce PowerShell's profile order after assigning the shell to its job.
const loadProfiles = String.raw`
if (Test-Path -LiteralPath $PROFILE.AllUsersAllHosts) { . $PROFILE.AllUsersAllHosts }
if (Test-Path -LiteralPath $PROFILE.AllUsersCurrentHost) { . $PROFILE.AllUsersCurrentHost }
if (Test-Path -LiteralPath $PROFILE.CurrentUserAllHosts) { . $PROFILE.CurrentUserAllHosts }
if (Test-Path -LiteralPath $PROFILE.CurrentUserCurrentHost) { . $PROFILE.CurrentUserCurrentHost }
`;

export function windowsManagedShellArgs(jobName?: string): string[] {
  const script = `
try {
  ${jobApi}
  ${jobName ? `[CockpitSessionJob]::Assign('${jobName}')` : "[CockpitSessionJob]::EnableKillOnShellExit()"}
} catch {
  [Console]::Error.WriteLine('Could not start managed PowerShell session: ' + $_.Exception.GetBaseException().Message)
  exit 1
}
${jobName ? loadProfiles : ""}`;
  return ["-NoLogo", "-NoProfile", "-NoExit", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}

// One process owns the job handles for this app, including after a terminal
// shell exits. EOF closes the handles without terminating ordinary jobs.
const holdJobs = String.raw`
${jobApi}
$jobs = @{}
while ($null -ne ($line = [Console]::ReadLine())) {
  $requestId, $command, $name = $line.Split(' ', 3)
  try {
    if ($command -eq 'create') {
      $jobs[$name] = [CockpitSessionJob]::Create($name)
    } elseif ($jobs.ContainsKey($name)) {
      [CockpitSessionJob]::Stop($jobs[$name])
      [void][CockpitSessionJob]::CloseHandle($jobs[$name])
      $jobs.Remove($name)
    }
    [Console]::WriteLine("$requestId OK")
  } catch {
    $message = $_.Exception.GetBaseException().Message -replace '[\r\n]', ' '
    [Console]::WriteLine("$requestId $message")
  }
}
`;

export class WindowsSessionJobs {
  private readonly helper: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, (message: string) => void>();
  private requestId = 0;
  private stopped = false;

  constructor(powerShell: string) {
    this.helper = spawn(powerShell, [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(holdJobs, "utf16le").toString("base64"),
    ], { windowsHide: true });
    this.helper.stderr.resume();
    createInterface({ input: this.helper.stdout }).on("line", (line) => {
      const delimiter = line.indexOf(" ");
      this.pending.get(Number(line.slice(0, delimiter)))?.(line.slice(delimiter + 1));
    });
    const onStop = (): void => {
      this.stopped = true;
      for (const complete of this.pending.values()) complete("Windows session process manager exited.");
    };
    this.helper.once("error", onStop);
    this.helper.once("exit", onStop);
    this.helper.stdin.on("error", onStop);
  }

  async create(): Promise<string> {
    const name = `Local\\CLI-Cockpit-${randomUUID()}`;
    try {
      await this.send("create", name);
    } catch (error: unknown) {
      // A slow helper may still have processed the request after the timeout.
      void this.stop(name).catch(() => undefined);
      throw error;
    }
    return name;
  }

  stop(name: string): Promise<void> {
    return this.send("stop", name);
  }

  dispose(): void {
    this.helper.stdin.end();
  }

  private async send(command: "create" | "stop", name: string): Promise<void> {
    if (this.stopped) throw new Error("Windows session process manager is unavailable.");
    const id = ++this.requestId;
    await new Promise<void>((resolve, reject) => {
      const complete = (message: string): void => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (message === "OK") resolve();
        else reject(new Error(message));
      };
      const timer = setTimeout(() => complete("Windows session process manager timed out."), 10_000);
      this.pending.set(id, complete);
      this.helper.stdin.write(`${id} ${command} ${name}\n`);
    });
  }
}
