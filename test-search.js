#!/usr/bin/env node
/**
 * Test harness that exercises the SAME logic as the `search_issues` MCP tool.
 *
 * Run:
 *   node test-search.js "project = INAT ORDER BY created DESC"
 *   node test-search.js "project = INAT ORDER BY created DESC" 10 0
 *
 * Args:
 *   $1  JQL string       (default: "project = INAT ORDER BY created DESC")
 *   $2  max_results      (default: 20, same as MCP tool default)
 *   $3  start_at         (default: 0)
 */

require("dotenv").config();
const axios = require("axios");

// ── replicate getJiraClient() from src/jira/client.ts ──────────────────────
const baseURL = process.env.JIRA_BASE_URL?.trim().replace(/\/$/, "");  // strip trailing slash
const email   = process.env.JIRA_USER_EMAIL?.trim();
const token   = process.env.JIRA_API_TOKEN?.trim();

if (!baseURL) { console.error("❌ JIRA_BASE_URL is not set"); process.exit(1); }
if (!token)   { console.error("❌ JIRA_API_TOKEN is not set"); process.exit(1); }

const headers = { "Content-Type": "application/json", Accept: "application/json" };
if (!email) headers["Authorization"] = `Bearer ${token}`;

const client = axios.create({
    baseURL: `${baseURL}/rest/api/3`,
    auth: email ? { username: email, password: token } : undefined,
    headers,
});

/** Mirror of jiraRequest<T>() in src/jira/client.ts */
async function jiraRequest(method, path, body) {
    const response = await client.request({ method, url: path, data: body });
    return response.data;
}

// ── replicate search_issues handler from src/tools/read.ts ─────────────────
const jql         = process.argv[2] || "project = INAT ORDER BY created DESC";
const max_results = parseInt(process.argv[3] ?? "20", 10);
const start_at    = parseInt(process.argv[4] ?? "0",  10);

const fields = [
    "summary", "status", "issuetype", "priority",
    "assignee", "reporter", "project", "labels", "created", "updated",
];

console.log(`\n🔍 JQL        : ${jql}`);
console.log(`   max_results: ${max_results}`);
console.log(`   start_at   : ${start_at}\n`);

(async () => {
    let result;

    // --- Primary path: POST /search/jql  (JIRA Cloud, same as MCP tool) ----
    try {
        console.log("⏳ Trying POST /search/jql …");
         result = await jiraRequest("POST", "/search/jql", {
            jql,
            maxResults: max_results,
            // NOTE: /search/jql does NOT accept startAt — it uses nextPageToken (cursor pagination)
            fields,
            fieldsByKeys: true,
        });
        console.log("✅ POST /search/jql succeeded\n");
    } catch (err) {
        const status = err.response?.status;
        const errBody = err.response?.data;
        console.warn(`⚠️  POST /search/jql (with fields) failed (HTTP ${status ?? err.message})`);
        if (errBody) console.warn("   →", JSON.stringify(errBody).slice(0, 300));

        if (status === 400) {
            // --- Fallback 2: POST /search/jql without field filter (same as MCP tool step 2) ---
            try {
                console.log("\n⏳ Retrying POST /search/jql without fields filter …");
                result = await jiraRequest("POST", "/search/jql", {
                    jql,
                    maxResults: max_results,
                    // NOTE: /search/jql does NOT accept startAt
                });
                console.log("✅ POST /search/jql (no fields) succeeded\n");
            } catch (err2) {
                const s2 = err2.response?.status;
                console.error(`❌ POST /search/jql (no fields) failed (HTTP ${s2 ?? err2.message})`);
                if (err2.response?.data) console.error("   →", JSON.stringify(err2.response.data).slice(0, 300));
                process.exit(1);
            }
        } else {
            // --- Fallback 3: GET /search (JIRA Server/DC or older Cloud) ---
            try {
                console.log("\n⏳ Falling back to GET /search …");
                const params = new URLSearchParams({
                    jql,
                    maxResults: String(max_results),
                    startAt:    String(start_at),
                    fields:     fields.join(","),
                });
                result = await jiraRequest("GET", `/search?${params}`);
                console.log("✅ GET /search succeeded\n");
            } catch (err2) {
                const s2 = err2.response?.status;
                console.error(`❌ GET /search also failed (HTTP ${s2 ?? err2.message})`);
                if (err2.response?.data) console.error("   →", JSON.stringify(err2.response.data).slice(0, 300));
                process.exit(1);
            }
        }
    }

    // ── format output identical to the MCP tool's JSON response ──────────
    const issues = (result.issues ?? []).map((i) => ({
        key:      i.key,
        summary:  i.fields.summary,
        status:   i.fields.status?.name,
        issuetype:i.fields.issuetype?.name,
        priority: i.fields.priority?.name,
        assignee: i.fields.assignee?.displayName ?? "Unassigned",
        updated:  i.fields.updated,
    }));

    const mcpPayload = { total: result.total, returned: issues.length, issues };

    console.log(`📋 total=${result.total}  returned=${issues.length}`);
    console.log();
    issues.forEach((i) =>
        console.log(`  • ${i.key}: ${i.summary} [${i.status}] — ${i.assignee}`)
    );

    console.log("\n── MCP tool JSON output (as Claude would receive) ──────────────────────");
    console.log(JSON.stringify(mcpPayload, null, 2));
})();
