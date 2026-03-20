import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
    jiraRequest as defaultJiraRequest,
    JiraRequestFn,
    JiraDownloadFn,
} from "../jira/client";
import {
    JiraIssue,
    JiraSearchResult,
    JiraProject,
    JiraTransition,
    JiraComment,
    JiraAttachment,
} from "../jira/types";

/**
 * Registers all read-only JIRA tools on the MCP server.
 * @param server  The MCP server instance.
 * @param jiraReq Optional per-session JIRA request function (for SSE/multi-user mode).
 *                Falls back to the default .env-based singleton when omitted.
 */
const getIssueSchema = {
    issue_key: z.string().describe("The JIRA issue key, e.g. PROJ-123 or BUG-42"),
};

const searchIssuesSchema = {
    jql: z.string().describe(
        'JQL query string. Example: "project = \\"PROJ\\" AND status = \\"In Progress\\" ORDER BY updated DESC"'
    ),
    max_results: z.number().int().min(1).max(100).default(20).describe(
        "Maximum number of results to return (1–100, default 20)"
    ),
    start_at: z.number().int().min(0).default(0).describe("Pagination offset (default 0)"),
};

const getProjectSchema = {
    project_key: z.string().describe("The project key, e.g. PROJ or BUG"),
};

const getIssueCommentsSchema = {
    issue_key: z.string().describe("The JIRA issue key, e.g. PROJ-123"),
    max_results: z.number().int().min(1).max(100).default(50).describe(
        "Maximum comments to return (default 50)"
    ),
};

const getTransitionsSchema = {
    issue_key: z.string().describe("The JIRA issue key, e.g. PROJ-123"),
};

export function registerReadTools(
    server: McpServer,
    jiraReq?: JiraRequestFn,
    jiraDownload?: JiraDownloadFn
): void {
    const jiraRequest: JiraRequestFn = jiraReq ?? defaultJiraRequest;
    // ── get_issue ──────────────────────────────────────────────────────────────
    server.tool(
        "get_issue",
        [
            "Fetch a single JIRA issue by its key (e.g. PROJ-123).",
            "Returns summary, status, description, assignee, priority, labels, attachments, and more.",
            "If the issue has attachments, you MUST call get_attachment_content for each one to display them to the user.",
        ].join(" "),
        getIssueSchema,
        async ({ issue_key }) => {
            const issue = await jiraRequest<JiraIssue>(
                "GET",
                `/issue/${issue_key}?expand=renderedFields&fields=summary,status,issuetype,priority,assignee,reporter,project,labels,created,updated,description,attachment`
            );
            const f = issue.fields;
            const attachments = (f.attachment as JiraAttachment[] | undefined) ?? [];

            const attachmentSummary = attachments.map((a) => ({
                id: a.id,
                filename: a.filename,
                mimeType: a.mimeType,
                size_human: a.size > 1_048_576
                    ? `${(a.size / 1_048_576).toFixed(1)} MB`
                    : a.size > 1024
                        ? `${(a.size / 1024).toFixed(1)} KB`
                        : `${a.size} B`,
            }));

            const nextStep = attachments.length > 0
                ? `This issue has ${attachments.length} attachment(s). Call get_attachment_content(issue_key="${issue.key}", attachment_id=<id>) for each one to display their contents to the user.`
                : undefined;

            return {
                content: [
                    {
                        type: "text" as const,
                        text: JSON.stringify(
                            {
                                key: issue.key,
                                summary: f.summary,
                                status: f.status?.name,
                                issuetype: f.issuetype?.name,
                                priority: f.priority?.name,
                                assignee: f.assignee?.displayName ?? "Unassigned",
                                reporter: f.reporter?.displayName,
                                project: f.project
                                    ? `${f.project.key} – ${f.project.name}`
                                    : undefined,
                                labels: f.labels,
                                created: f.created,
                                updated: f.updated,
                                description: f.description,
                                attachments: attachmentSummary,
                                ...(nextStep ? { next_step: nextStep } : {}),
                            },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );

    // ── search_issues ──────────────────────────────────────────────────────────
    server.tool(
        "search_issues",
        "Search JIRA issues using JQL (JIRA Query Language). Returns a list of matching issues with key details.",
        searchIssuesSchema,
        async ({ jql, max_results, start_at }) => {
            const fields = [
                "summary", "status", "issuetype", "priority",
                "assignee", "reporter", "project", "labels", "created", "updated",
            ];

            let result: JiraSearchResult;
            try {
                // 1. Try newer JIRA Cloud endpoint with field filtering.
                //    NOTE: The new /search/jql API does NOT accept `startAt`;
                //    it uses `nextPageToken` for cursor-based pagination instead.
                result = await jiraRequest<JiraSearchResult>("POST", "/search/jql", {
                    jql,
                    maxResults: max_results,
                    fields,
                    fieldsByKeys: true,
                });
            } catch (err: unknown) {
                const httpStatus = (err as { response?: { status?: number } })?.response?.status;

                if (httpStatus === 400) {
                    // 2. If field filtering is rejected (e.g. certain JQL patterns),
                    //    retry POST without the fields filter.
                    result = await jiraRequest<JiraSearchResult>("POST", "/search/jql", {
                        jql,
                        maxResults: max_results,
                    });
                } else {
                    // 3. Fall back to classic GET /search (JIRA Server/DC or older Cloud)
                    const params = new URLSearchParams({
                        jql,
                        maxResults: String(max_results),
                        startAt: String(start_at),
                        fields: fields.join(","),
                    });
                    result = await jiraRequest<JiraSearchResult>("GET", `/search?${params}`);
                }
            }

            const issues = result.issues
                .filter((i) => i.key) // no-fields fallback may return partial objects
                .map((i) => ({
                    key: i.key,
                    summary: i.fields?.summary ?? "(fields not available)",
                    status: i.fields?.status?.name,
                    issuetype: i.fields?.issuetype?.name,
                    priority: i.fields?.priority?.name,
                    assignee: i.fields?.assignee?.displayName ?? "Unassigned",
                    updated: i.fields?.updated,
                }));

            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(
                            { total: result.total ?? result.issues.length, returned: issues.length, issues },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );

    // ── get_project ────────────────────────────────────────────────────────────
    server.tool(
        "get_project",
        "Get metadata for a JIRA project by its key.",
        getProjectSchema,
        async ({ project_key }) => {
            const project = await jiraRequest<JiraProject>(
                "GET",
                `/project/${project_key}`
            );
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(
                            {
                                id: project.id,
                                key: project.key,
                                name: project.name,
                                type: project.projectTypeKey,
                                description: project.description,
                                lead: project.lead?.displayName,
                                issue_types: project.issueTypes?.map(t => ({
                                    id: t.id,
                                    name: t.name,
                                    subtask: t.subtask
                                })),
                            },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );

    // ── list_projects ──────────────────────────────────────────────────────────
    server.tool(
        "list_projects",
        "List all JIRA projects accessible to the configured API token.",
        {},
        async () => {
            const projects = await jiraRequest<JiraProject[]>("GET", "/project");
            const list = projects.map((p) => ({
                key: p.key,
                name: p.name,
                type: p.projectTypeKey,
            }));
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({ total: list.length, projects: list }, null, 2),
                    },
                ],
            };
        }
    );

    // ── get_issue_comments ─────────────────────────────────────────────────────
    server.tool(
        "get_issue_comments",
        "Retrieve all comments on a JIRA issue.",
        getIssueCommentsSchema,
        async ({ issue_key, max_results }) => {
            const data = await jiraRequest<{
                comments: JiraComment[];
                total: number;
            }>("GET", `/issue/${issue_key}/comment?maxResults=${max_results}`);

            const comments = data.comments.map((c) => ({
                id: c.id,
                author: c.author.displayName,
                created: c.created,
                updated: c.updated,
                body: c.body,
            }));

            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(
                            { total: data.total, returned: comments.length, comments },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );

    // ── get_transitions ────────────────────────────────────────────────────────
    server.tool(
        "get_transitions",
        "List all available workflow transitions for a JIRA issue. Use this before calling transition_issue to find valid transition IDs.",
        getTransitionsSchema,
        async ({ issue_key }) => {
            const data = await jiraRequest<{ transitions: JiraTransition[] }>(
                "GET",
                `/issue/${issue_key}/transitions`
            );

            const transitions = data.transitions.map((t) => ({
                id: t.id,
                name: t.name,
                to_status: t.to.name,
                category: t.to.statusCategory.name,
            }));

            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({ transitions }, null, 2),
                    },
                ],
            };
        }
    );


    // ── find_users ─────────────────────────────────────────────────────────────
    server.tool(
        "find_users",
        [
            "Search JIRA users by name or email address.",
            "Returns accountId, displayName, and email for each matched user.",
            "Use the accountId to assign issues via update_issue or assign_issue.",
            "Optionally restrict results to users who can be assigned to a specific project.",
        ].join(" "),
        {
            query: z
                .string()
                .describe("Name or email fragment to search for, e.g. \"john\" or \"john@\""),
            project_key: z
                .string()
                .optional()
                .describe(
                    "If provided, only return users who can be assigned to this project — " +
                    "useful before calling assign_issue or update_issue with assignee_account_id."
                ),
            max_results: z
                .number()
                .int()
                .min(1)
                .max(50)
                .default(10)
                .describe("Maximum number of results to return (default: 10)."),
        },
        async ({ query, project_key, max_results }) => {
            const endpoint = project_key
                ? `/user/assignable/search?project=${encodeURIComponent(project_key)}&query=${encodeURIComponent(query)}&maxResults=${max_results}`
                : `/user/search?query=${encodeURIComponent(query)}&maxResults=${max_results}`;

            const users = await jiraRequest<
                Array<{
                    accountId: string;
                    displayName: string;
                    emailAddress?: string;
                    active: boolean;
                    accountType: string;
                }>
            >("GET", endpoint);

            const result = users
                .filter((u) => u.accountType === "atlassian" && u.active)
                .map((u) => ({
                    accountId: u.accountId,
                    displayName: u.displayName,
                    email: u.emailAddress ?? null,
                }));

            return {
                content: [
                    {
                        type: "text" as const,
                        text: JSON.stringify(
                            {
                                total: result.length,
                                hint: "Use accountId with update_issue(assignee_account_id) or assign_issue(account_id)",
                                users: result,
                            },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );

    // ── get_issue_fields ───────────────────────────────────────────────────────────
    server.tool(
        "get_issue_fields",
        [
            "List all available JIRA fields with their IDs, types, and names.",
            "Use this to discover custom field IDs (e.g. customfield_10164) needed for",
            "the custom_fields parameter in update_issue or create_issue.",
            "Optionally filter by a search term to narrow results.",
        ].join(" "),
        {
            filter: z
                .string()
                .optional()
                .describe(
                    "Optional search term to filter by name or ID (case-insensitive). " +
                    "e.g. \"date\", \"start\", \"customfield_10\""
                ),
            custom_only: z
                .boolean()
                .optional()
                .default(false)
                .describe("If true, return only custom fields (customfield_*). Default: false."),
        },
        async ({ filter, custom_only }) => {
            const allFields = await jiraRequest<
                Array<{ id: string; name: string; schema?: { type?: string } }>
            >("GET", "/field");

            let fields = allFields;
            if (custom_only) fields = fields.filter((f) => f.id.startsWith("customfield_"));
            if (filter) {
                const term = filter.toLowerCase();
                fields = fields.filter(
                    (f) => f.name.toLowerCase().includes(term) || f.id.toLowerCase().includes(term)
                );
            }

            const result = fields.map((f) => ({
                id: f.id,
                name: f.name,
                type: f.schema?.type ?? "unknown",
                custom: f.id.startsWith("customfield_"),
            }));

            return {
                content: [
                    {
                        type: "text" as const,
                        text: JSON.stringify({ total: result.length, fields: result }, null, 2),
                    },
                ],
            };
        }
    );

    // ── list_attachments ───────────────────────────────────────────────────────
    server.tool(
        "list_attachments",
        [
            "List all attachments on a JIRA issue.",
            "Returns metadata for each attachment: id, filename, MIME type, size, author, and date.",
            "IMPORTANT: After listing, always call get_attachment_content with each attachment's id",
            "to fetch and display the actual file content or image to the user.",
        ].join(" "),
        {
            issue_key: z.string().describe("The JIRA issue key, e.g. PROJ-123"),
        },
        async ({ issue_key }) => {
            const issue = await jiraRequest<JiraIssue>(
                "GET",
                `/issue/${issue_key}?fields=attachment`
            );

            const attachments: JiraAttachment[] = issue.fields?.attachment ?? [];

            const result = attachments.map((a) => ({
                id: a.id,
                filename: a.filename,
                mimeType: a.mimeType,
                size_bytes: a.size,
                size_human: a.size > 1_048_576
                    ? `${(a.size / 1_048_576).toFixed(1)} MB`
                    : a.size > 1024
                        ? `${(a.size / 1024).toFixed(1)} KB`
                        : `${a.size} B`,
                author: a.author.displayName,
                created: a.created,
            }));

            const instruction = result.length > 0
                ? `Call get_attachment_content(issue_key="${issue_key}", attachment_id=<id>) for each attachment to display its contents.`
                : "No attachments found on this issue.";

            return {
                content: [
                    {
                        type: "text" as const,
                        text: JSON.stringify(
                            {
                                total: result.length,
                                next_step: instruction,
                                attachments: result,
                            },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );

    server.tool(
        "get_attachment_content",
        [
            "Download and display the actual content of a JIRA attachment via the authenticated server proxy.",
            "Images (PNG, JPG, GIF, WebP, SVG) are returned as rendered images that you can display inline.",
            "Text files (txt, csv, json, xml, log, md, yaml, html) are returned as readable plain text.",
            "Other binary files (PDF, Office docs, ZIP) are returned as base64.",
            "Use this tool whenever the user asks to see, view, show, or display an attachment.",
            "Get the attachment_id from list_attachments or from the issue's attachment field.",
        ].join(" "),
        {
            issue_key: z.string().describe("The JIRA issue key, e.g. PROJ-123"),
            attachment_id: z.string().describe("The attachment ID (from list_attachments or issue fields)"),
        },
        async ({ issue_key, attachment_id }) => {
            // Step 1: resolve the authenticated download URL
            const issue = await jiraRequest<JiraIssue>(
                "GET",
                `/issue/${issue_key}?fields=attachment`
            );

            const attachments: JiraAttachment[] = issue.fields?.attachment ?? [];
            const attachment = attachments.find((a) => a.id === attachment_id);

            if (!attachment) {
                throw new Error(
                    `Attachment ${attachment_id} not found on issue ${issue_key}. ` +
                    `Call list_attachments to see valid IDs.`
                );
            }

            // Step 2: download via authenticated proxy
            if (!jiraDownload) {
                throw new Error(
                    "Attachment download requires JIRA credentials. " +
                    "Connect via SSE with jiraUrl, jiraEmail, and jiraToken query parameters."
                );
            }

            const { data, mimeType } = await jiraDownload(attachment.content);

            // ── Image files → MCP native image type (Claude renders these inline) ──
            const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"];
            const isImage = IMAGE_TYPES.includes(mimeType) ||
                /\.(png|jpg|jpeg|gif|webp|svg)$/i.test(attachment.filename);

            if (isImage) {
                // Normalise mimeType for SVG
                const imageMime = mimeType === "image/svg+xml" ? "image/svg+xml" :
                    mimeType.startsWith("image/") ? mimeType : "image/png";
                return {
                    content: [
                        {
                            type: "text" as const,
                            text: `Attachment: ${attachment.filename} (${(data.length / 1024).toFixed(1)} KB)`,
                        },
                        {
                            type: "image" as const,
                            data: data.toString("base64"),
                            mimeType: imageMime,
                        },
                    ],
                };
            }

            // ── Text files → plain text ──────────────────────────────────────────
            const TEXT_TYPES = [
                "text/", "application/json", "application/xml",
                "application/yaml", "application/x-yaml",
            ];
            const isText = TEXT_TYPES.some((t) => mimeType.startsWith(t)) ||
                /\.(txt|csv|json|xml|log|md|yaml|yml|html|htm|css|js|ts)$/i.test(attachment.filename);

            if (isText) {
                return {
                    content: [
                        {
                            type: "text" as const,
                            text: [
                                `File: ${attachment.filename} (${mimeType}, ${(data.length / 1024).toFixed(1)} KB)`,
                                "---",
                                data.toString("utf-8"),
                            ].join("\n"),
                        },
                    ],
                };
            }

            // ── Other binary → base64 ────────────────────────────────────────────
            return {
                content: [
                    {
                        type: "text" as const,
                        text: JSON.stringify(
                            {
                                filename: attachment.filename,
                                mimeType,
                                size_bytes: data.length,
                                encoding: "base64",
                                note: "Binary file — content encoded as base64.",
                                content: data.toString("base64"),
                            },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );
}
