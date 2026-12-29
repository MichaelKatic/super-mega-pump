import { describe, expect, it } from "vitest";
import { createSmpMcpServer } from "../index.js";

describe("Super Mega Pump MCP Server", () => {
  it("handles initialize, ping, and tools/list in client mode", async () => {
    const server = createSmpMcpServer("client");

    const init = await server.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
    });
    expect(init?.result).toMatchObject({
      protocolVersion: "2025-03-26",
      serverInfo: { name: "super-mega-pump" },
    });

    const list = await server.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    const tools = (list?.result as { tools: Array<{ name: string }> }).tools;
    const names = tools.map((t) => t.name);
    expect(names).toContain("smp_run_turn");
    expect(names).toContain("smp_list_providers");
    expect(names).toContain("smp_whoami");
    expect(names).toContain("smp_get_diff");
    expect(names).toContain("smp_generate_image");
    expect(names).toContain("smp_generate_images");
    expect(names).toContain("smp_image_quota");
  });

  it("validates image tool input before spending any quota", async () => {
    const server = createSmpMcpServer("client");
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await server.handleRequest({
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name, arguments: args },
      });
      return res?.result as { isError?: boolean; content: Array<{ text: string }> };
    };
    expect((await call("smp_generate_image", { outDir: "x" })).isError).toBe(true);
    expect((await call("smp_generate_image", { prompt: "a cat" })).content[0]!.text).toMatch(/outDir/);
    expect((await call("smp_generate_images", { jobs: [], outDir: "x" })).isError).toBe(true);
    expect((await call("smp_generate_images", { jobs: [{ name: "n" }], outDir: "x" })).content[0]!.text).toMatch(/prompt/);
  });

  it("exposes browser_* tools in browser mode", async () => {
    const server = createSmpMcpServer("browser");
    const list = await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const names = (list?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["browser_status", "browser_read_page", "browser_click", "browser_screenshot"]),
    );
  });

  it("exposes built-in adapter tools in tools mode", async () => {
    const server = createSmpMcpServer("tools");
    const list = await server.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const tools = (list?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toEqual(["ask_user_question", "capture_screen"]);

    const call = await server.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "ask_user_question",
        arguments: { question: "Deploy now?" },
      },
    });
    const content = (call?.result as { content: Array<{ text: string }> }).content;
    expect(JSON.parse(content[0]!.text)).toMatchObject({
      status: "prompt_recorded",
      question: "Deploy now?",
    });
  });

  it("returns JSON-RPC error for unknown tool", async () => {
    const server = createSmpMcpServer("client");
    const resp = await server.handleRequest({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "does_not_exist" },
    });
    expect(resp?.error?.code).toBe(-32601);
  });
});
