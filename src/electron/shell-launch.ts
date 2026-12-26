import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { delimiter, isAbsolute, join, posix } from "node:path";

export function getShellLaunch(
  platform = process.platform,
  environment = process.env,
  userHome = homedir(),
  loginShell = userInfo().shell,
): { file: string; args: string[]; path: string } {
  if (platform === "win32") {
    const systemPowerShell = join(environment.SystemRoot ?? "C:\\Windows",
      "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return {
      file: existsSync(systemPowerShell) ? systemPowerShell : "powershell.exe",
      args: ["-NoLogo", "-NoExit"],
      path: environment.PATH ?? "",
    };
  }
  // Bootstrap commands use POSIX syntax. Other login shells (e.g. fish) use
  // zsh here, rather than receiving incompatible commands. No rc files change.
  const preferred = loginShell || environment.SHELL || "/bin/zsh";
  const file = ["/bin/zsh", "/bin/bash"].includes(preferred) ? preferred : "/bin/zsh";
  return {
    file,
    args: ["-il"],
    path: [...new Set([
      posix.join(userHome, ".local", "bin"),
      posix.join(userHome, ".npm-global", "bin"),
      "/opt/homebrew/bin", "/usr/local/bin",
      ...(environment.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(":"),
    ].filter(Boolean))].join(":"),
  };
}

/** Only on explicit launch or request. No CLI execution or sign-in. */
export async function cliPath(command:"agy"|"gemini"|"claude"|"codex", path:string, local=process.env.LOCALAPPDATA) {
  const directories = path.split(delimiter).filter(Boolean);
  if (process.platform==="win32" && local && command==="agy") directories.push(join(local,"agy","bin"));
  const suffixes = process.platform==="win32" ? [".exe",".cmd"] : [""];
  for (const dir of directories) {
    if (!isAbsolute(dir) || dir.startsWith("\\\\")) continue;
    for (const suffix of suffixes) {
      try {
        if ((await stat(join(dir,command+suffix))).isFile()) return directories.join(delimiter);
      } catch { /* unavailable PATH entry */ }
    }
  }
  return undefined;
}

export const googlePath=cliPath;

export async function detectClis(){
  const {path}=getShellLaunch();
  const tools=["codex","claude","gemini","agy"] as const;
  return Promise.all(tools.map(async name=>({name,found:!!await cliPath(name,path)})));
}
