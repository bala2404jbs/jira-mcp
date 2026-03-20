import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import * as fs from "fs";
import * as path from "path";
import {
    jiraRequest as defaultJiraRequest,
    JiraRequestFn,
    JiraUploadFn,
} from "../jira/client";
import { JiraIssue } from "../jira/types";

/**
 * Registers all write/mutate JIRA tools on the MCP server.
 * @param server   The MCP server instance.
 * @param jiraReq  Optional per-session JIRA request function.
 * @param baseUrl  Optional JIRA base URL for constructing browse links.
 */
export function registerWriteTools(
    server: McpServer,
    jiraReq?: JiraRequestFn,
    baseUrl?: string,
    jiraUpload?: JiraUploadFn
): void {
    const jiraRequest: JiraRequestFn = jiraReq ?? defaultJiraRequest;
    const jiraBaseUrl = (baseUrl ?? process.env.JIRA_BASE_URL ?? "").replace(/\/+$/, "");
    const browseUrl = (key: string) => jiraBaseUrl ? `${jiraBaseUrl}/browse/${key}` : `/browse/${key}`;
    // ── create_issue ───────────────────────────────────────────────────────────
    server.tool(
        "create_issue",
        "Create a new JIRA issue. Returns the key and URL of the created issue.",
        {
            project_key: z
                .string()
                .describe("Key of the project to create the issue in, e.g. PROJ"),
            summary: z.string().describe("Short title / summary of the issue"),
            issue_type: z
                .string()
                .default("Task")
                .describe('Issue type name, e.g. "Task", "Bug", "Story", "Epic"'),
            description: z
                .string()
                .optional()
                .describe("Full description of the issue (plain text)"),
            priority: z
                .string()
                .optional()
                .describe('Priority name, e.g. "Highest", "High", "Medium", "Low", "Lowest"'),
            assignee_account_id: z
                .string()
                .optional()
                .describe("Atlassian account ID of the person to assign the issue to"),
            labels: z
                .array(z.string())
                .optional()
                .describe("List of labels to add to the issue"),
            due_date: z
                .string()
                .optional()
                .describe("Due date in YYYY-MM-DD format, e.g. \"2024-12-31\""),
            start_date: z
                .string()
                .optional()
                .describe("Start date in YYYY-MM-DD format (maps to customfield_10015)"),
            custom_fields: z
                .record(z.unknown())
                .optional()
                .describe(
                    "Any additional JIRA fields keyed by their field ID. " +
                    "Use get_issue_fields to discover IDs. " +
                    "E.g. { \"customfield_10164\": \"2024-01-15T09:00:00.000+0530\" }"
                ),
        },
        async ({
            project_key,
            summary,
            issue_type,
            description,
            priority,
            assignee_account_id,
            labels,
            due_date,
            start_date,
            custom_fields,
        }) => {
            const fields: Record<string, unknown> = {
                project: { key: project_key },
                summary,
                issuetype: { name: issue_type },
            };

            if (description) {
                // JIRA Cloud REST API v3 uses ADF (Atlassian Document Format) for description
                fields["description"] = {
                    version: 1,
                    type: "doc",
                    content: [
                        {
                            type: "paragraph",
                            content: [{ type: "text", text: description }],
                        },
                    ],
                };
            }

            if (priority) fields["priority"] = { name: priority };
            if (assignee_account_id)
                fields["assignee"] = { accountId: assignee_account_id };
            if (labels?.length) fields["labels"] = labels;
            if (due_date) fields["duedate"] = due_date;
            if (start_date) fields["customfield_10015"] = start_date;
            if (custom_fields) Object.assign(fields, custom_fields);

            const created = await jiraRequest<{ id: string; key: string; self: string }>(
                "POST",
                "/issue",
                { fields }
            );

            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(
                            {
                                success: true,
                                key: created.key,
                                id: created.id,
                                url: browseUrl(created.key),
                            },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );

    // ── update_issue ───────────────────────────────────────────────────────────
    server.tool(
        "update_issue",
        [
            "Update fields on an existing JIRA issue.",
            "Supports: summary, description, priority, labels, assignee,",
            "due_date, start_date, actual_start_date, actual_end_date,",
            "planned_start_date, planned_end_date, and any arbitrary field via custom_fields.",
            "Date format: YYYY-MM-DD (date fields) or YYYY-MM-DDTHH:mm:ss.sss+HHMM (datetime fields).",
            "Pass an empty string to clear a date field.",
            "Use get_issue_fields to discover field IDs for other custom fields.",
        ].join(" "),
        {
            issue_key: z.string().describe("The JIRA issue key, e.g. PROJ-123"),
            summary: z.string().optional().describe("New summary / title"),
            description: z
                .string()
                .optional()
                .describe("New description text (replaces existing)"),
            priority: z.string().optional().describe('Priority name, e.g. "High"'),
            assignee_account_id: z
                .string()
                .nullable()
                .optional()
                .describe("Account ID to assign to, or null to unassign"),
            labels: z
                .array(z.string())
                .optional()
                .describe("Replacement label list (replaces all existing labels)"),
            // ── date fields ────────────────────────────────────────────────────
            due_date: z
                .string()
                .optional()
                .describe("Due date in YYYY-MM-DD format, e.g. \"2024-12-31\". Pass \"\" to clear."),
            start_date: z
                .string()
                .optional()
                .describe("Start date in YYYY-MM-DD format (customfield_10015). Pass \"\" to clear."),
            actual_start_date: z
                .string()
                .optional()
                .describe(
                    "Actual Start Date as ISO 8601 datetime (customfield_10164). " +
                    "e.g. \"2024-01-15T09:00:00.000+0530\". Pass \"\" to clear."
                ),
            actual_end_date: z
                .string()
                .optional()
                .describe(
                    "Actual End Date as ISO 8601 datetime (customfield_10165). " +
                    "e.g. \"2024-03-31T18:00:00.000+0530\". Pass \"\" to clear."
                ),
            planned_start_date: z
                .string()
                .optional()
                .describe(
                    "Planned start date as ISO 8601 datetime (customfield_10045). " +
                    "e.g. \"2024-01-01T09:00:00.000+0530\". Pass \"\" to clear."
                ),
            planned_end_date: z
                .string()
                .optional()
                .describe(
                    "Planned end date as ISO 8601 datetime (customfield_10046). " +
                    "e.g. \"2024-12-31T18:00:00.000+0530\". Pass \"\" to clear."
                ),
            // ── escape hatch for any other custom field ─────────────────────────
            custom_fields: z
                .record(z.unknown())
                .optional()
                .describe(
                    "Any additional JIRA fields keyed by their field ID. " +
                    "Use get_issue_fields to discover IDs. " +
                    "E.g. { \"customfield_10094\": \"2024-06-30\" } for Client Due Date."
                ),
        },
        async ({
            issue_key,
            summary,
            description,
            priority,
            assignee_account_id,
            labels,
            due_date,
            start_date,
            actual_start_date,
            actual_end_date,
            planned_start_date,
            planned_end_date,
            custom_fields,
        }) => {
            const fields: Record<string, unknown> = {};

            // ── standard fields ────────────────────────────────────────────────
            if (summary) fields["summary"] = summary;
            if (description !== undefined) {
                fields["description"] = {
                    version: 1,
                    type: "doc",
                    content: [
                        {
                            type: "paragraph",
                            content: [{ type: "text", text: description }],
                        },
                    ],
                };
            }
            if (priority) fields["priority"] = { name: priority };
            if (assignee_account_id !== undefined) {
                fields["assignee"] = assignee_account_id
                    ? { accountId: assignee_account_id }
                    : null;
            }
            if (labels !== undefined) fields["labels"] = labels;

            // ── date fields (empty string → null to clear) ─────────────────────
            // date fields:     YYYY-MM-DD
            // datetime fields: ISO 8601  e.g. 2024-01-15T09:00:00.000+0530
            if (due_date !== undefined)
                fields["duedate"] = due_date || null;
            if (start_date !== undefined)
                fields["customfield_10015"] = start_date || null;
            if (actual_start_date !== undefined)
                fields["customfield_10164"] = actual_start_date || null;
            if (actual_end_date !== undefined)
                fields["customfield_10165"] = actual_end_date || null;
            if (planned_start_date !== undefined)
                fields["customfield_10045"] = planned_start_date || null;
            if (planned_end_date !== undefined)
                fields["customfield_10046"] = planned_end_date || null;

            // ── arbitrary custom fields ────────────────────────────────────────
            if (custom_fields) Object.assign(fields, custom_fields);

            await jiraRequest("PUT", `/issue/${issue_key}`, { fields });

            return {
                content: [
                    {
                        type: "text" as const,
                        text: JSON.stringify(
                            {
                                success: true,
                                key: issue_key,
                                updated_fields: Object.keys(fields),
                                url: browseUrl(issue_key),
                            },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );


    // ── set_issue_dates ───────────────────────────────────────────────────────────
    // Dedicated tool: maps JIRA UI labels directly to field parameters so the AI
    // knows exactly which parameter to use for "Due date", "Actual End Date" etc.
    server.tool(
        "set_issue_dates",
        [
            "Set date fields on a JIRA issue using the exact JIRA UI field names.",
            "Maps to: Start date, Due date, Actual Start Date, Actual End Date,",
            "Planned start date, Planned end date.",
            "date fields use YYYY-MM-DD format.",
            "Datetime fields (Actual/Planned) use ISO 8601 e.g. 2026-03-01T09:00:00.000+0530.",
            "Pass empty string to clear a field.",
        ].join(" "),
        {
            issue_key: z.string().describe("The JIRA issue key, e.g. PROJ-123"),
            start_date: z
                .string()
                .optional()
                .describe("JIRA UI label: \"Start date\". Format: YYYY-MM-DD. Pass \"\" to clear."),
            due_date: z
                .string()
                .optional()
                .describe("JIRA UI label: \"Due date\". Format: YYYY-MM-DD. Pass \"\" to clear."),
            actual_start_date: z
                .string()
                .optional()
                .describe(
                    "JIRA UI label: \"Actual Start Date\". " +
                    "Format: ISO 8601 datetime e.g. \"2026-03-01T09:00:00.000+0530\". Pass \"\" to clear."
                ),
            actual_end_date: z
                .string()
                .optional()
                .describe(
                    "JIRA UI label: \"Actual End Date\". " +
                    "Format: ISO 8601 datetime e.g. \"2026-03-31T18:00:00.000+0530\". Pass \"\" to clear."
                ),
            planned_start_date: z
                .string()
                .optional()
                .describe(
                    "JIRA UI label: \"Planned start date\". " +
                    "Format: ISO 8601 datetime e.g. \"2026-03-01T09:00:00.000+0530\". Pass \"\" to clear."
                ),
            planned_end_date: z
                .string()
                .optional()
                .describe(
                    "JIRA UI label: \"Planned end date\". " +
                    "Format: ISO 8601 datetime e.g. \"2026-12-31T18:00:00.000+0530\". Pass \"\" to clear."
                ),
        },
        async ({
            issue_key,
            start_date,
            due_date,
            actual_start_date,
            actual_end_date,
            planned_start_date,
            planned_end_date,
        }) => {
            const fields: Record<string, unknown> = {};
            if (start_date !== undefined) fields["customfield_10015"] = start_date || null;
            if (due_date !== undefined) fields["duedate"] = due_date || null;
            if (actual_start_date !== undefined) fields["customfield_10164"] = actual_start_date || null;
            if (actual_end_date !== undefined) fields["customfield_10165"] = actual_end_date || null;
            if (planned_start_date !== undefined) fields["customfield_10045"] = planned_start_date || null;
            if (planned_end_date !== undefined) fields["customfield_10046"] = planned_end_date || null;

            if (Object.keys(fields).length === 0) {
                return {
                    content: [{
                        type: "text" as const,
                        text: JSON.stringify({ success: false, error: "No date fields provided." }),
                    }],
                };
            }

            await jiraRequest("PUT", `/issue/${issue_key}`, { fields });

            return {
                content: [{
                    type: "text" as const,
                    text: JSON.stringify(
                        {
                            success: true,
                            key: issue_key,
                            updated_fields: Object.keys(fields),
                            url: browseUrl(issue_key),
                        },
                        null,
                        2
                    ),
                }],
            };
        }
    );

    // ── add_comment ────────────────────────────────────────────────────────────
    server.tool(
        "add_comment",
        "Add a comment to a JIRA issue.",
        {
            issue_key: z.string().describe("The JIRA issue key, e.g. PROJ-123"),
            comment: z.string().describe("The comment text to add"),
        },
        async ({ issue_key, comment }) => {
            const result = await jiraRequest<{ id: string; created: string }>(
                "POST",
                `/issue/${issue_key}/comment`,
                {
                    body: {
                        version: 1,
                        type: "doc",
                        content: [
                            {
                                type: "paragraph",
                                content: [{ type: "text", text: comment }],
                            },
                        ],
                    },
                }
            );

            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(
                            {
                                success: true,
                                comment_id: result.id,
                                created: result.created,
                                issue_url: browseUrl(issue_key),
                            },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );

    // ── transition_issue ───────────────────────────────────────────────────────
    server.tool(
        "transition_issue",
        'Move a JIRA issue to a new workflow state using a transition ID. Use get_transitions first to discover valid IDs (e.g. "In Progress", "Done").',
        {
            issue_key: z.string().describe("The JIRA issue key, e.g. PROJ-123"),
            transition_id: z
                .string()
                .describe(
                    "The numeric transition ID from get_transitions, e.g. \"21\""
                ),
            comment: z
                .string()
                .optional()
                .describe("Optional comment to add when transitioning"),
        },
        async ({ issue_key, transition_id, comment }) => {
            const body: Record<string, unknown> = {
                transition: { id: transition_id },
            };

            if (comment) {
                body["update"] = {
                    comment: [
                        {
                            add: {
                                body: {
                                    version: 1,
                                    type: "doc",
                                    content: [
                                        {
                                            type: "paragraph",
                                            content: [{ type: "text", text: comment }],
                                        },
                                    ],
                                },
                            },
                        },
                    ],
                };
            }

            await jiraRequest("POST", `/issue/${issue_key}/transitions`, body);

            // Fetch updated status
            const updated = await jiraRequest<JiraIssue>(
                "GET",
                `/issue/${issue_key}?fields=status`
            );

            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(
                            {
                                success: true,
                                key: issue_key,
                                new_status: updated.fields.status?.name,
                                url: browseUrl(issue_key),
                            },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );

    // ── assign_issue ───────────────────────────────────────────────────────────
    server.tool(
        "assign_issue",
        "Assign a JIRA issue to a user by their Atlassian account ID, or unassign it.",
        {
            issue_key: z.string().describe("The JIRA issue key, e.g. PROJ-123"),
            account_id: z
                .string()
                .nullable()
                .describe("Atlassian account ID of the assignee, or null to unassign"),
        },
        async ({ issue_key, account_id }) => {
            await jiraRequest("PUT", `/issue/${issue_key}/assignee`, {
                accountId: account_id,
            });

            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(
                            {
                                success: true,
                                key: issue_key,
                                assignee: account_id ?? "Unassigned",
                                url: browseUrl(issue_key),
                            },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );

    // ── delete_issue ───────────────────────────────────────────────────────────
    server.tool(
        "delete_issue",
        "Permanently delete a JIRA issue. This action cannot be undone.",
        {
            issue_key: z.string().describe("The JIRA issue key to delete, e.g. PROJ-123"),
            delete_subtasks: z
                .boolean()
                .default(true)
                .describe("Also delete subtasks of this issue (default: true)"),
        },
        async ({ issue_key, delete_subtasks }) => {
            await jiraRequest(
                "DELETE",
                `/issue/${issue_key}?deleteSubtasks=${delete_subtasks}`
            );

            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(
                            {
                                success: true,
                                deleted: issue_key,
                                subtasks_deleted: delete_subtasks,
                            },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );

    // ── upload_attachment ──────────────────────────────────────────────────────
    server.tool(
        "upload_attachment",
        [
            "Upload a file as an attachment to a JIRA issue.",
            "Provide either a local file path (file_path) or a base64-encoded string (base64_content) with a filename.",
            "The file will appear in the JIRA issue's Attachments section.",
        ].join(" "),
        {
            issue_key: z.string().describe("The JIRA issue key, e.g. PROJ-123"),
            file_path: z
                .string()
                .optional()
                .describe("Absolute path to the local file to upload, e.g. /tmp/report.pdf"),
            base64_content: z
                .string()
                .optional()
                .describe("Base64-encoded file content (use when you already have the data in memory)"),
            filename: z
                .string()
                .optional()
                .describe("Filename to use for the attachment (required when using base64_content)"),
            mime_type: z
                .string()
                .optional()
                .describe('MIME type of the file, e.g. "application/pdf" or "image/png". Auto-detected when file_path is used.'),
        },
        async ({ issue_key, file_path, base64_content, filename, mime_type }) => {
            if (!jiraUpload) {
                throw new Error(
                    "Attachment upload requires per-session credentials. " +
                    "Connect via SSE with jiraUrl, jiraEmail, and jiraToken query parameters."
                );
            }

            let fileBuffer: Buffer;
            let resolvedFilename: string;
            let resolvedMime = mime_type ?? "application/octet-stream";

            if (file_path) {
                // Read from local filesystem
                if (!fs.existsSync(file_path)) {
                    throw new Error(`File not found: ${file_path}`);
                }
                fileBuffer = fs.readFileSync(file_path);
                resolvedFilename = filename ?? path.basename(file_path);

                // Simple MIME type guess by extension
                if (!mime_type) {
                    const ext = path.extname(file_path).toLowerCase();
                    const MIME_MAP: Record<string, string> = {
                        ".pdf": "application/pdf",
                        ".png": "image/png",
                        ".jpg": "image/jpeg",
                        ".jpeg": "image/jpeg",
                        ".gif": "image/gif",
                        ".txt": "text/plain",
                        ".csv": "text/csv",
                        ".json": "application/json",
                        ".xml": "application/xml",
                        ".doc": "application/msword",
                        ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                        ".xls": "application/vnd.ms-excel",
                        ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ".zip": "application/zip",
                        ".log": "text/plain",
                    };
                    resolvedMime = MIME_MAP[ext] ?? "application/octet-stream";
                }
            } else if (base64_content) {
                if (!filename) {
                    throw new Error(
                        "filename is required when uploading via base64_content."
                    );
                }
                fileBuffer = Buffer.from(base64_content, "base64");
                resolvedFilename = filename;
            } else {
                throw new Error(
                    "Provide either file_path (local path) or base64_content + filename."
                );
            }

            const created = await jiraUpload(
                issue_key,
                resolvedFilename,
                fileBuffer,
                resolvedMime
            );

            return {
                content: [
                    {
                        type: "text" as const,
                        text: JSON.stringify(
                            {
                                success: true,
                                issue_key,
                                uploaded_filename: resolvedFilename,
                                size_bytes: fileBuffer.length,
                                url: browseUrl(issue_key),
                                attachments_created: created,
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
