import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { join } from "node:path";

export async function localClient(
  server: string,
  root: string,
  signal?: AbortSignal,
) {
  const client = new Client({ name: "operational-dogfood", version: "1" });

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [server, root],
    stderr: "pipe",
    env: {
      PATH: process.env.PATH ?? "",
      CRAP_DATA_DIR: join(root, ".crap-local/runtime"),
      CRAP_LANGUAGE_DIR: join(root, ".crap-local/languages"),
    },
  });

  // Diagnostics must not block the child or enter the aggregate artifact.
  transport.stderr?.on("data", () => undefined);

  try {
    await client.connect(transport, { timeout: 3000, signal });

    return { client, transport };
  } catch (error) {
    await client.close();
    throw error;
  }
}

export async function callLocal(
  client: Client,
  name: string,
  args: Parameters<Client["callTool"]>[0]["arguments"],
  signal?: AbortSignal,
) {
  const result = await client.callTool({ name, arguments: args }, undefined, {
    timeout: 3000,
    signal,
  });

  const parsed = z
    .object({
      content: z.array(z.object({ text: z.string() })),
      isError: z.boolean().optional(),
    })
    .parse(result);

  const text = parsed.content[0].text;

  if (parsed.isError) throw Error(text);

  return text;
}

const reportPage = z.object({
  snapshot: z.object({
    id: z.string(),
    functions: z.number(),
    skipped: z.array(z.unknown()),
  }),
  total: z.number(),
  items: z.array(
    z.object({ file: z.string(), symbol: z.string(), complexity: z.number() }),
  ),
});

export async function readPage(
  client: Client,
  snapshot?: string,
  signal?: AbortSignal,
) {
  const text = await callLocal(
    client,
    "get_repository_report",
    { limit: 1, snapshot },
    signal,
  );

  const page = reportPage.parse(JSON.parse(text));

  if (
    page.snapshot.skipped.length ||
    page.total !== 1000 ||
    page.items[0]?.complexity !== 2
  )
    throw Error("Report violated the fixture contract");

  if (snapshot && page.snapshot.id !== snapshot)
    throw Error("Snapshot identity changed");

  return page.snapshot.id;
}
