#!/usr/bin/env node

/**
 * md-manager MCP Server
 *
 * This MCP server enables Claude Code CLI to interact with your
 * md-manager knowledge base through natural language.
 *
 * Usage:
 *   npx md-manager-mcp-server
 *
 * Environment variables:
 *   NOESIS_API_TOKEN - API token for Noesis backend authentication. Without it, the server uses the
 *                      token that `noesis-mcp login` saved for NOESIS_API_URL (src/credentials.ts)
 *   NOESIS_API_URL   - Base URL of Noesis backend (e.g., http://localhost:5555); with a saved token
 *                      it may be left out, and is then https://noesisbrain.com
 *   GEMINI_API_KEY   - (Optional) Gemini API key for semantic search
 *
 * Add to .mcp.json (project root):
 *   {
 *     "mcpServers": {
 *       "md-manager": {
 *         "command": "node",
 *         "args": ["./md-manager-mcp-server/dist/index.js"],
 *         "env": {
 *           "NOESIS_API_TOKEN": "${NOESIS_API_TOKEN}",
 *           "NOESIS_API_URL": "${NOESIS_API_URL}"
 *         }
 *       }
 *     }
 *   }
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as dotenv from 'dotenv';
import * as path from 'path';
import { fileURLToPath } from 'url';

import { NoesisClient } from './api/NoesisClient.js';
import { registerTools } from './tools/index.js';
import { serverConfig, type TokenSource } from './credentials.js';

// ES module equivalent of __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// The variables as the user set them, before a .env file adds any: `login` must not take one from there.
const ownEnv = { ...process.env };

// Load .env from project root (two levels up from dist/)
dotenv.config({ path: path.join(__dirname, '../../.env') });
// Also try loading from md-manager root (three levels up)
dotenv.config({ path: path.join(__dirname, '../../../.env') });

/**
 * The Noesis address, and where the token comes from: the variable NOESIS_API_TOKEN, else the token
 * that `noesis-mcp login` saved for this address.
 */
function getApiConfig(): { token: TokenSource; apiBaseUrl: string } {
  const config = serverConfig();
  if (!('missing' in config)) return config;

  console.error('');
  console.error('╔══════════════════════════════════════════════════════════════╗');
  console.error(config.missing === 'token'
    ? '║  ERROR: This computer has no Noesis API token                ║'
    : '║  ERROR: NOESIS_API_TOKEN is set, but NOESIS_API_URL is not   ║');
  console.error('╟──────────────────────────────────────────────────────────────╢');
  console.error('║  In Claude Code, type /noesis-init and follow its steps.     ║');
  console.error('║                                                              ║');
  console.error('║  By hand:                                                    ║');
  console.error('║  1. Open Noesis web UI                                       ║');
  console.error('║  2. Go to Settings > API Tokens                              ║');
  console.error('║  3. Generate a new token                                     ║');
  console.error('║  4. Set both variables for this MCP server:                  ║');
  console.error('║                                                              ║');
  console.error('║     NOESIS_API_TOKEN=noe_your_token_here                     ║');
  console.error('║     NOESIS_API_URL=https://noesisbrain.com                   ║');
  console.error('╚══════════════════════════════════════════════════════════════╝');
  console.error('');
  process.exit(1);
}

/**
 * Get Gemini API key (optional, for semantic search)
 */
function getGeminiApiKey(): string | undefined {
  return process.env.GEMINI_API_KEY;
}

async function main(): Promise<void> {
  // Subcommand routing: `noesis-mcp setup [...]` runs the setup CLI instead of the MCP server.
  const subcommand = process.argv[2];
  if (subcommand === 'setup' || subcommand === 'upgrade') {
    const { runSetup } = await import('./cli/setup.js');
    try {
      await runSetup(process.argv.slice(3));
    } catch (err) {
      console.error(`\nnoesis-mcp setup failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    return;
  }

  // `noesis-mcp login [...]` signs in with the browser and saves the token (TCK-2154).
  if (subcommand === 'login') {
    const { parseLoginArgs, runLogin } = await import('./cli/login.js');
    try {
      const command = parseLoginArgs(process.argv.slice(3));
      if (command.check) {
        const { checkSetup } = await import('./cli/loginCheck.js');
        console.log(JSON.stringify(await checkSetup(command, { env: ownEnv }), null, 2));
      } else {
        process.exitCode = await runLogin(command, { env: ownEnv });
      }
    } catch (err) {
      console.error(`noesis-mcp login: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
    return;
  }

  // `noesis-mcp report <file> [--send]` sends an error report to the maker of Noesis (TCK-2179).
  if (subcommand === 'report') {
    const { parseReportArgs, runReport } = await import('./cli/report.js');
    try {
      process.exitCode = await runReport(parseReportArgs(process.argv.slice(3)), { env: ownEnv });
    } catch (err) {
      console.error(`noesis-mcp report: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
    return;
  }

  // `noesis-mcp agent` runs the Local Agent daemon (ai_mode = claude-subscription):
  // it polls the Noesis agent-job queue and runs jobs on your own Claude subscription.
  if (subcommand === 'agent') {
    const { runAgentDaemon, resolveAgentConfig } = await import('./agent/runner.js');
    try {
      const cfg = resolveAgentConfig();
      const controller = new AbortController();
      for (const sig of ['SIGINT', 'SIGTERM'] as const) {
        process.on(sig, () => { console.error(`\n[noesis-agent] ${sig} — shutting down`); controller.abort(); });
      }
      await runAgentDaemon(cfg, controller.signal);
    } catch (err) {
      console.error(`\nnoesis-mcp agent failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    return;
  }

  // Get API configuration
  const { token, apiBaseUrl } = getApiConfig();
  const geminiApiKey = getGeminiApiKey();

  console.error(`md-manager MCP server connecting to Noesis API...`);
  console.error(`  API URL: ${apiBaseUrl}`);
  console.error(`  Token: ${token.kind === 'env' ? 'from NOESIS_API_TOKEN' : 'saved by "noesis-mcp login"'}`);

  if (geminiApiKey) {
    console.error('  Gemini API key found - semantic search enabled');
  } else {
    console.error('  GEMINI_API_KEY not set - semantic search disabled');
  }

  // Initialize API client (replaces direct database access)
  const client = new NoesisClient(apiBaseUrl, token.current);

  // Phase 50: fire-and-forget device-home report. Lets the web UI resolve
  // stored `~/Noesis/...` paths to this machine's absolute form for display.
  // Failures (offline, server down) just leave the cache as-is; next startup retries.
  client.reportDeviceHomeDir().catch((err) => {
    console.error(`[noesis-mcp] reportDeviceHomeDir failed (non-fatal): ${err?.message || err}`);
  });

  // Create MCP server
  const server = new McpServer({
    name: 'noesis',
    version: '0.4.0'  // Phase 8: API Token Authentication
  });

  // Register tools with API client
  registerTools(server, { client, geminiApiKey });

  // Handle graceful shutdown
  process.on('SIGINT', async () => {
    console.error('Shutting down md-manager MCP server...');
    await client.close();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    console.error('Shutting down md-manager MCP server...');
    await client.close();
    process.exit(0);
  });

  // Start server with stdio transport
  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error('md-manager MCP server started (API mode)');
}

main().catch((error) => {
  console.error('Failed to start md-manager MCP server:', error);
  process.exit(1);
});
