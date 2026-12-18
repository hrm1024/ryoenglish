import { spawn } from "node:child_process";
import { once } from "node:events";

const origin = "http://127.0.0.1:3014";
const processes = [];
const start = (args, env = process.env) => {
  const child = spawn(process.execPath, args, { env, stdio: "inherit", windowsHide: true });
  processes.push(child);
  return child;
};

async function waitFor(url) {
  for (let retry = 0; retry < 50; retry++) {
    try { await fetch(url, { signal: AbortSignal.timeout(900) }); return; }
    catch { await new Promise((resolve) => setTimeout(resolve, 200)); }
  }
  throw new Error(`Test server did not start: ${url}`);
}

try {
  start(["tests/local-supabase.mjs"]);
  await waitFor("http://127.0.0.1:3013/health");
  start(["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "3014"], {
    ...process.env, SUPABASE_URL: "http://127.0.0.1:3013",
    SUPABASE_PUBLISHABLE_KEY: "fixture-publishable", RYO_SUPABASE_SECRET_KEY: "fixture-new-service",
    SUPABASE_SECRET_KEY: "fixture-old-service",
  });
  await waitFor(origin);
  const script = start(["tests/check-http.mjs"], { ...process.env, RYO_CHECK_URL: origin });
  const [code] = await once(script, "exit");
  process.exitCode = code ?? 1;
} finally {
  for (const child of processes) if (child.exitCode === null) child.kill();
}
