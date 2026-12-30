/** Opens pages in the browsers of this computer. */

/** Opens a page, and gives what closes the browser. The folder is for its settings */
export type Open = (url: string, folder: string) => Close | Promise<Close>;
/** Gives what the browser has written about errors */
type Close = () => Promise<string>;

const { ProgramFiles, "ProgramFiles(x86)": oldProgramFiles } = process.env;

const chromium = (folder: string) => [
  ...["--headless", "--disable-gpu", "--no-first-run"],
  `--user-data-dir=${folder}`,
];

const PROGRAMS = [
  {
    name: "Chrome",
    paths: [
      `${ProgramFiles}/Google/Chrome/Application/chrome.exe`,
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      Bun.which("google-chrome"),
    ],
    options: chromium,
  },
  {
    name: "Edge",
    paths: [
      `${oldProgramFiles}/Microsoft/Edge/Application/msedge.exe`,
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      Bun.which("microsoft-edge"),
    ],
    options: chromium,
  },
  {
    name: "Firefox",
    paths: [
      `${ProgramFiles}/Mozilla Firefox/firefox.exe`,
      "/Applications/Firefox.app/Contents/MacOS/firefox",
      Bun.which("firefox"),
    ],
    options: (folder: string) => ["--headless", "--no-remote", "--profile", folder],
  },
];

/** The browsers that are installed. */
export async function findBrowsers(): Promise<Map<string, Open>> {
  const browsers = new Map<string, Open>();

  for (const { name, paths, options } of PROGRAMS) {
    for (const path of paths) {
      if (path && !browsers.has(name) && (await Bun.file(path).exists())) {
        browsers.set(name, (url, folder) => openProgram([path, ...options(folder), url], folder));
      }
    }
  }

  if (Bun.which("safaridriver")) {
    browsers.set("Safari", openSafari);
  }

  return browsers;
}

function openProgram(command: string[], folder: string): Close {
  const errors = Bun.file(`${folder}.log`);
  const program = Bun.spawn(command, { stdio: ["ignore", "ignore", errors] });

  return async () => {
    program.kill();
    // Windows can take a minute until a browser is really gone, and what it said is in the file already
    program.unref();

    return errors.text();
  };
}

/** Safari has no options for this, only a server that takes orders (W3C WebDriver). */
async function openSafari(url: string, folder: string): Promise<Close> {
  const port = 4459;
  const close = openProgram(["safaridriver", "-p", String(port)], folder);

  const order = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}/session${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    return ((await response.json()) as { value: { sessionId?: string; message?: string } }).value;
  };

  /** The server takes a moment, and does not wait long enough when Safari opens for the first time. */
  const start = async (until = Date.now() + 120_000): Promise<string> => {
    const { sessionId, message } = await order("POST", "", { capabilities: {} }).catch(error => ({
      sessionId: undefined,
      message: String(error),
    }));

    if (sessionId) {
      return sessionId;
    }

    if (Date.now() > until) {
      await close();
      throw new Error(`Safari does not open: ${message}`);
    }

    await Bun.sleep(200);

    return start(until);
  };

  const sessionId = await start();

  await order("POST", `/${sessionId}/url`, { url });

  return async () => {
    await order("DELETE", `/${sessionId}`);

    return close();
  };
}
