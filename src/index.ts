#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadEnvFile, readConfig } from "./config.js";
import { createServer } from "./server.js";

// stdout carries the MCP protocol, so everything else goes to stderr.
try {
  loadEnvFile();
  const config = readConfig();
  if (!config.accessKey || !config.secretKey) {
    console.error("[repliz-mcp] REPLIZ_ACCESS_KEY or REPLIZ_SECRET_KEY is empty: tools will return an error.");
  }
  await createServer(config).connect(new StdioServerTransport());
  console.error(`[repliz-mcp] ready${config.readOnly ? " (read-only)" : ""}`);
} catch (error) {
  console.error("[repliz-mcp] failed to start:", error instanceof Error ? error.message : error);
  process.exit(1);
}
