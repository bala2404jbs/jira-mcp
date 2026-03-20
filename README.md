# JIRA MCP Server

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server that connects an AI assistant (such as **Claude** or **Cursor**) directly to Atlassian **JIRA Cloud** or **JIRA Server/Data Center**, enabling it to read and write tickets through natural language.

---

## Features

### Read Operations
| Tool | Description |
|---|---|
| `get_issue` | Fetch a single issue by key (e.g. `PROJ-123`) |
| `search_issues` | Run a JQL query and return matching issues |
| `get_project` | Get project metadata by key |
| `list_projects` | List all accessible projects |
| `get_issue_comments` | List all comments on an issue |
| `get_transitions` | List available workflow transitions for an issue |
| `find_users` | Search JIRA users by name or email |
| `get_issue_fields` | List all available JIRA fields (including custom fields) |
| `list_attachments` | List all attachments on an issue (name, size, type, ID) |
| `get_attachment_content` | Download and return attachment content via authenticated proxy |

### Write Operations
| Tool | Description |
|---|---|
| `create_issue` | Create a new issue (summary, type, priority, description, labels) |
| `update_issue` | Update any writable fields on an existing issue |
| `set_issue_dates` | Set date fields using exact JIRA UI field names |
| `add_comment` | Append a comment to an issue |
| `transition_issue` | Move an issue through its workflow (e.g. → In Progress → Done) |
| `assign_issue` | Assign or unassign an issue |
| `delete_issue` | Permanently delete an issue |
| `upload_attachment` | Upload a file to a JIRA issue (local path or base64) |

---

## Prerequisites

- **Node.js** >= 18 (works on 17 with warnings)
- A **JIRA Cloud** or **JIRA Server/DC** instance
- A valid **API token** (Cloud) or **Personal Access Token** (Server/DC)

---

## Setup

### 1. Clone & Install

```bash
git clone <repo-url> jira-mcp
cd jira-mcp
npm install
```

### 2. Configure Environment

```bash
cp .env.example .env
```

Edit `.env` (only required for server-side default credentials or stdio mode):

```env
# JIRA Cloud
JIRA_BASE_URL=https://yourcompany.atlassian.net
JIRA_USER_EMAIL=your@email.com
JIRA_API_TOKEN=your_api_token_here

# JIRA Server/DC (PAT — leave JIRA_USER_EMAIL blank)
# JIRA_BASE_URL=https://jira.yourcompany.com
# JIRA_API_TOKEN=your_personal_access_token

# Transport mode: "sse" for HTTP server, leave blank for stdio (default)
MCP_TRANSPORT=

# SSE server settings (only needed in SSE mode)
PORT=3000
HOST=0.0.0.0
```

> **Get a JIRA Cloud API token**: https://id.atlassian.com/manage-profile/security/api-tokens

### 3. Build

```bash
npm run build
```

### 4. Run

```bash
# stdio mode (default — for Claude Desktop / CLI tools)
npm start

# SSE / HTTP mode (for Cursor, remote clients, ngrok, hosted deployments)
npm run start:sse

# During development (runs TypeScript directly, no build needed)
npm run dev        # stdio
npm run dev:sse    # SSE
```

---

## Transport Modes

The server supports **two transport modes**:

| Mode | Flag / Env | Best For |
|---|---|---|
| **stdio** (default) | *(none)* | Claude Desktop, MCP Inspector, CLI |
| **SSE / HTTP** | `--sse` or `MCP_TRANSPORT=sse` | Cursor, remote web clients, ngrok, hosted deployments |

### Selecting the mode

```bash
# Via CLI flag
node dist/index.js --sse

# Via environment variable
MCP_TRANSPORT=sse node dist/index.js

# Custom port / host
PORT=8080 HOST=127.0.0.1 MCP_TRANSPORT=sse node dist/index.js
```

### SSE HTTP Endpoints

Once started in SSE mode the following endpoints are available:

| Endpoint | Method | Purpose |
|---|---|---|
| `/sse` | `GET` | Client connects here to open the event stream |
| `/messages?sessionId=<id>` | `POST` | Client sends JSON-RPC messages here |
| `/health` | `GET` | Health check — returns `{"status":"ok","transport":"sse"}` |

---

## Credential-Based Access (SSE Mode)

In SSE mode every connecting client can supply **their own JIRA credentials** directly in the SSE URL as query parameters. This means:

- The server does **not** need to store everyone's credentials
- Each user connects with their own JIRA account
- Multiple different JIRA instances can be used simultaneously
- If no query params are provided the server falls back to the `.env` credentials

### Query Parameters

| Parameter | Required | Description |
|---|---|---|
| `jiraUrl` | ✅ Yes | Base URL of your JIRA instance |
| `jiraToken` | ✅ Yes | API token (JIRA Cloud) or Personal Access Token (Server/DC) |
| `jiraEmail` | ☑️ Cloud only | Your Atlassian account email (omit for Server/DC PAT auth) |

### URL Formats

**JIRA Cloud (email + API token):**
```
http://localhost:3000/sse?jiraUrl=https://yourcompany.atlassian.net&jiraEmail=you@company.com&jiraToken=YOUR_API_TOKEN
```

**JIRA Server / Data Center (PAT — no email needed):**
```
http://localhost:3000/sse?jiraUrl=https://jira.yourcompany.com&jiraToken=YOUR_PAT
```

**Via ngrok public URL:**
```
https://your-ngrok-domain.ngrok-free.app/sse?jiraUrl=https://yourcompany.atlassian.net&jiraEmail=you@company.com&jiraToken=YOUR_API_TOKEN
```

> **Security:** Always use **HTTPS** (ngrok provides this automatically) so credentials are encrypted in transit. Never share URLs containing tokens in plain text.

---

## Connecting to Claude Desktop (stdio mode)

Add this to your `claude_desktop_config.json`  
(usually at `~/.config/claude/claude_desktop_config.json` on Linux/Mac):

```json
{
  "mcpServers": {
    "jira": {
      "command": "node",
      "args": ["/absolute/path/to/jira-mcp/dist/index.js"],
      "env": {
        "JIRA_BASE_URL": "https://yourcompany.atlassian.net",
        "JIRA_USER_EMAIL": "your@email.com",
        "JIRA_API_TOKEN": "your_api_token_here"
      }
    }
  }
}
```

Restart Claude Desktop — the JIRA tools will appear automatically.

---

## Connecting via SSE URL (Cursor)

### Step 1 — Start the SSE server

```bash
npm run start:sse
# Server logs:
#   JIRA MCP server running in SSE mode
#   SSE endpoint : http://localhost:3000/sse
```

### Step 2 — Add to Cursor

Open Cursor → **Settings** → **MCP** → Edit `mcp.json`, then add:

**Option A — Credentials in the URL (recommended for personal use):**

```json
{
  "mcpServers": {
    "jira": {
      "url": "http://localhost:3000/sse?jiraUrl=https://yourcompany.atlassian.net&jiraEmail=you@company.com&jiraToken=YOUR_API_TOKEN"
    }
  }
}
```

**Option B — Credentials in server `.env` (single shared account):**

```json
{
  "mcpServers": {
    "jira": {
      "url": "http://localhost:3000/sse"
    }
  }
}
```

### Step 3 — Expose publicly with ngrok (optional)

```bash
ngrok http 3000
```

Then use your ngrok URL in Cursor:

```json
{
  "mcpServers": {
    "jira": {
      "url": "https://your-ngrok-domain.ngrok-free.app/sse?jiraUrl=https://yourcompany.atlassian.net&jiraEmail=you@company.com&jiraToken=YOUR_API_TOKEN"
    }
  }
}
```

---

## Inspecting Tools (without Claude)

```bash
npx @modelcontextprotocol/inspector dist/index.js
```

Open the link printed in the terminal to browse and test all tools interactively.

---

## Example Prompts

Once connected you can say:

- *"Search for all open bugs in the PROJ project"*
- *"Create a new Task in PROJ called 'Fix login timeout' with High priority"*
- *"Add a comment to PROJ-42 saying the fix will be deployed tonight"*
- *"Move PROJ-42 to Done"*
- *"Assign PROJ-42 to account ID 5b10a2844c20165700ede21g"*
- *"Show me the last 10 issues updated in project CORE"*
- *"Find users with email containing john@"*
- *"List all custom field IDs available in my JIRA"*

---

## Project Structure

```
jira-mcp/
├── src/
│   ├── index.ts              # Entry point — stdio + SSE transport, per-session credentials
│   ├── jira/
│   │   ├── client.ts         # JIRA REST client factory (per-session + .env fallback)
│   │   └── types.ts          # TypeScript interfaces for JIRA API responses
│   └── tools/
│       ├── read.ts           # Read-only MCP tools (8 tools)
│       └── write.ts          # Write/mutate MCP tools (7 tools)
├── .env.example              # Environment variable reference
├── package.json
└── tsconfig.json
```

---

## Authentication Reference

| Scenario | Auth Method | Required Params |
|---|---|---|
| JIRA Cloud (URL param) | HTTP Basic Auth | `jiraUrl` + `jiraEmail` + `jiraToken` |
| JIRA Server/DC (URL param) | Bearer PAT | `jiraUrl` + `jiraToken` |
| JIRA Cloud (.env / stdio) | HTTP Basic Auth | `JIRA_BASE_URL` + `JIRA_USER_EMAIL` + `JIRA_API_TOKEN` |
| JIRA Server/DC (.env / stdio) | Bearer PAT | `JIRA_BASE_URL` + `JIRA_API_TOKEN` (no email) |

> **Priority:** URL params always take precedence over `.env` variables. If neither is set the server returns a `401` error with a helpful message.

---

## Working with Attachments

The MCP server acts as an **authenticated proxy** to JIRA's attachment API, solving the problem where AI assistants cannot directly access JIRA's media server.

### List attachments on an issue
```
list_attachments(issue_key: "PROJ-123")
```
Returns: `id`, `filename`, `mimeType`, `size_human`, `author`, `created`.

### Download attachment content
```
get_attachment_content(issue_key: "PROJ-123", attachment_id: "12345")
```
- **Text files** (`.txt`, `.csv`, `.json`, `.xml`, `.log`, `.md`, `.yaml`, `.html`) → returned as **plain text**
- **Binary files** (images, PDFs, Office docs, etc.) → returned as **base64** string

### Upload a file to an issue
```
# From a local file path:
upload_attachment(issue_key: "PROJ-123", file_path: "/tmp/report.pdf")

# From base64 content:
upload_attachment(issue_key: "PROJ-123", filename: "data.csv", base64_content: "...")
```

### Example prompts
- *"List all attachments on PROJ-123"*
- *"Show me the content of the log file attached to PROJ-123"*
- *"Upload /tmp/screenshot.png to PROJ-456"*

