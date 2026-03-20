import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import * as http from "http";
import * as dotenv from "dotenv";
import { registerReadTools } from "./tools/read";
import { registerWriteTools } from "./tools/write";
import {
    createJiraClient,
    createJiraDownloader,
    createJiraUploader,
    credsFromEnv,
    JiraCredentials,
} from "./jira/client";

// Load .env file if present
dotenv.config();

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Extract JIRA credentials from URL query params.
 * Supports:
 *   ?jiraUrl=https://x.atlassian.net&jiraEmail=me@co.com&jiraToken=XXX   (Cloud)
 *   ?jiraUrl=https://jira.co.com&jiraToken=PAT                            (Server/DC)
 * Falls back to .env if none provided.
 */
function credentialsFromQuery(params: URLSearchParams): JiraCredentials | null {
    const jiraUrl = params.get("jiraUrl")?.trim();
    const jiraToken = params.get("jiraToken")?.trim();
    const jiraEmail = params.get("jiraEmail")?.trim() || undefined;

    if (jiraUrl && jiraToken) {
        return { baseUrl: jiraUrl, email: jiraEmail, token: jiraToken };
    }

    // Fall back to environment variables
    return credsFromEnv();
}

function createMcpServer(creds: JiraCredentials): McpServer {
    const server = new McpServer({
        name: "jira-mcp",
        version: "1.0.0",
    });

    const jiraReq = createJiraClient(creds);
    const jiraDownload = createJiraDownloader(creds);
    const jiraUpload = createJiraUploader(creds);

    registerReadTools(server, jiraReq, jiraDownload);
    registerWriteTools(server, jiraReq, creds.baseUrl, jiraUpload);

    return server;
}

// ─── Stdio Mode ────────────────────────────────────────────────────────────────
async function runStdio(): Promise<void> {
    const creds = credsFromEnv();
    if (!creds) {
        process.stderr.write(
            "Error: JIRA_BASE_URL and JIRA_API_TOKEN must be set in .env for stdio mode.\n"
        );
        process.exit(1);
    }

    const server = createMcpServer(creds);
    const transport = new StdioServerTransport();
    await server.connect(transport);
    process.stderr.write("JIRA MCP server running on stdio\n");
}

// ─── SSE / HTTP Mode ───────────────────────────────────────────────────────────
async function runSse(): Promise<void> {
    const port = parseInt(process.env.PORT ?? "3000", 10);
    const host = process.env.HOST ?? "0.0.0.0";

    // Map sessionId → transport for POST routing
    const transports = new Map<string, SSEServerTransport>();

    const httpServer = http.createServer(async (req, res) => {
        const url = new URL(req.url ?? "/", `http://${req.headers.host}`);

        // ── Health check ─────────────────────────────────────
        if (req.method === "GET" && url.pathname === "/health") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ status: "ok", transport: "sse" }));
            return;
        }

        // ── SSE connection endpoint ───────────────────────────
        if (req.method === "GET" && url.pathname === "/sse") {
            const creds = credentialsFromQuery(url.searchParams);
            if (!creds) {
                res.writeHead(401, { "Content-Type": "application/json" });
                res.end(
                    JSON.stringify({
                        error:
                            "Missing JIRA credentials. Provide jiraUrl, jiraToken " +
                            "(and optionally jiraEmail) as query parameters, or set " +
                            "JIRA_BASE_URL / JIRA_API_TOKEN in .env on the server.",
                    })
                );
                return;
            }

            const server = createMcpServer(creds);
            const transport = new SSEServerTransport("/messages", res);

            transports.set(transport.sessionId, transport);

            transport.onclose = () => {
                transports.delete(transport.sessionId);
                process.stderr.write(`[SSE] Session closed: ${transport.sessionId}\n`);
            };

            transport.onerror = (err) => {
                process.stderr.write(
                    `[SSE] Error on session ${transport.sessionId}: ${err.message}\n`
                );
            };

            await server.connect(transport);
            process.stderr.write(
                `[SSE] New session started: ${transport.sessionId} (jiraUrl: ${creds.baseUrl})\n`
            );
            return;
        }

        // ── Message POST endpoint ─────────────────────────────
        if (req.method === "POST" && url.pathname === "/messages") {
            const sessionId = url.searchParams.get("sessionId");
            if (!sessionId) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Missing sessionId query parameter" }));
                return;
            }

            const transport = transports.get(sessionId);
            if (!transport) {
                res.writeHead(404, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: `Session not found: ${sessionId}` }));
                return;
            }

            await transport.handlePostMessage(req, res);
            return;
        }

        // ── 404 catch-all ─────────────────────────────────────
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Not found" }));
    });

    httpServer.listen(port, host, () => {
        const displayHost = host === "0.0.0.0" ? "localhost" : host;
        process.stderr.write(
            `JIRA MCP server running in SSE mode\n` +
            `  SSE endpoint : http://${displayHost}:${port}/sse\n` +
            `\n` +
            `  ── Per-user credentials (embed in SSE URL) ─────────────────────\n` +
            `  Cloud:      http://${displayHost}:${port}/sse?jiraUrl=https://your.atlassian.net&jiraEmail=you@co.com&jiraToken=TOKEN\n` +
            `  Server/DC:  http://${displayHost}:${port}/sse?jiraUrl=https://jira.co.com&jiraToken=PAT\n` +
            `\n` +
            `  POST endpoint: http://${displayHost}:${port}/messages\n` +
            `  Health check : http://${displayHost}:${port}/health\n`
        );
    });
}

// ─── Entry point ──────────────────────────────────────────────────────────────
async function main(): Promise<void> {
    const useSSE =
        process.argv.includes("--sse") ||
        process.env.MCP_TRANSPORT?.toLowerCase() === "sse";

    if (useSSE) {
        await runSse();
    } else {
        await runStdio();
    }
}

main().catch((err) => {
    process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
});
