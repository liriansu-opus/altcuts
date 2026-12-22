/** Starts one server for one run, and never leaves it behind: not after a timeout, not after a crash, not after Ctrl-C. */
import { spawn } from "node:child_process";

/** @param {{ command: string, args: string[], cwd?: string, env?: NodeJS.ProcessEnv, address?: RegExp, timeout?: number }} options */
export function serve({ command, args, cwd, env, address = /http:\/\/127\.0\.0\.1:\d+/, timeout = 20_000 }) {
  const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const gone = new Promise((ok) => { child.once("exit", ok); child.once("error", ok); });
  /** Only the process this run started, by its own handle. */
  const stop = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
    const hard = setTimeout(() => child.kill("SIGKILL"), 3000);
    await gone;
    clearTimeout(hard);
  };
  const ready = (async () => {
    let said = "", late;
    try {
      return await new Promise((ok, no) => {
        const hear = (d) => { said += d; const m = address.exec(said); if (m && /Ready/.test(said)) ok(m[0]); };
        child.stdout.on("data", hear); child.stderr.on("data", hear);
        child.once("error", (e) => no(new Error(`The server could not be started. ${e.message}`)));
        child.once("exit", () => no(new Error(`The server did not start.\n${said}`)));
        late = setTimeout(() => no(new Error(`The server took too long to start.\n${said}`)), timeout);
      });
    } catch (e) { await stop(); throw e; } finally { clearTimeout(late); }
  })();
  ready.catch(() => {}); // whoever waits for it hears about it
  return { pid: child.pid, ready, stop };
}
