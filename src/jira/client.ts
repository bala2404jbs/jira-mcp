import axios, { AxiosInstance } from "axios";
// eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any
const FormData: any = require("form-data");

export interface JiraCredentials {
    baseUrl: string;
    email?: string;   // Cloud: Atlassian account email
    token: string;    // Cloud: API token  |  Server/DC: PAT
}

/**
 * Build a JIRA Axios client from explicit credentials.
 */
function buildClient(creds: JiraCredentials): AxiosInstance {
    let baseURL = creds.baseUrl.trim().replace(/\/+$/, "");
    const email = creds.email?.trim();
    const token = creds.token.trim();

    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
    };

    // Cloud: Basic Auth (email + token)
    // Server/DC: Bearer PAT (no email)
    const auth = email ? { username: email, password: token } : undefined;
    if (!email) {
        headers["Authorization"] = `Bearer ${token}`;
    }

    return axios.create({
        baseURL: `${baseURL}/rest/api/3`,
        auth,
        headers,
    });
}

/**
 * Read JIRA credentials from environment variables.
 * Returns null if the required variables are not set.
 */
export function credsFromEnv(): JiraCredentials | null {
    const baseUrl = process.env.JIRA_BASE_URL?.trim();
    const token = process.env.JIRA_API_TOKEN?.trim();
    if (!baseUrl || !token) return null;
    return {
        baseUrl,
        email: process.env.JIRA_USER_EMAIL?.trim() || undefined,
        token,
    };
}

export type JiraRequestFn = <T = unknown>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown
) => Promise<T>;

/**
 * Downloads attachment content via an authenticated JIRA request.
 * Returns the raw buffer and the response mime type.
 */
export type JiraDownloadFn = (
    contentUrl: string
) => Promise<{ data: Buffer; mimeType: string }>;

/**
 * Uploads a file as an attachment to a JIRA issue.
 * Returns the created attachment metadata array.
 */
export type JiraUploadFn = (
    issueKey: string,
    filename: string,
    fileBuffer: Buffer,
    mimeType?: string
) => Promise<unknown[]>;

/**
 * Create a per-session jiraRequest function bound to the given credentials.
 */
export function createJiraClient(creds: JiraCredentials): JiraRequestFn {
    const client = buildClient(creds);

    return async function jiraRequest<T = unknown>(
        method: "GET" | "POST" | "PUT" | "DELETE",
        path: string,
        body?: unknown
    ): Promise<T> {
        try {
            const response = await client.request<T>({
                method,
                url: path,
                data: body,
            });
            return response.data;
        } catch (error: any) {
            if (axios.isAxiosError(error) && error.response) {
                const data = error.response.data as any;
                const status = error.response.status;
                const messages = data.errorMessages || [];
                const errors = data.errors || {};

                let errorDetail = "";
                if (messages.length > 0) {
                    errorDetail = messages.join(", ");
                } else if (Object.keys(errors).length > 0) {
                    errorDetail = Object.entries(errors)
                        .map(([field, msg]) => `${field}: ${msg}`)
                        .join(", ");
                } else {
                    errorDetail = error.message;
                }

                throw new Error(`JIRA API error (${status}): ${errorDetail}`);
            }
            throw error;
        }
    };
}

/**
 * Create a per-session authenticated downloader.
 * Downloads the raw binary content of a JIRA attachment URL.
 */
export function createJiraDownloader(creds: JiraCredentials): JiraDownloadFn {
    const email = creds.email?.trim();
    const token = creds.token.trim();

    const auth = email ? { username: email, password: token } : undefined;
    const authHeader = !email ? `Bearer ${token}` : undefined;

    return async function jiraDownload(contentUrl: string) {
        const response = await axios.get<Buffer>(contentUrl, {
            responseType: "arraybuffer",
            auth,
            headers: authHeader ? { Authorization: authHeader } : {},
            maxRedirects: 5,
        });

        const mimeType =
            (response.headers["content-type"] as string | undefined) ??
            "application/octet-stream";

        return { data: Buffer.from(response.data), mimeType };
    };
}

/**
 * Create a per-session authenticated uploader.
 * Uploads a file buffer as a multipart attachment to a JIRA issue.
 */
export function createJiraUploader(creds: JiraCredentials): JiraUploadFn {
    const baseURL = creds.baseUrl.trim().replace(/\/+$/, "");
    const email = creds.email?.trim();
    const token = creds.token.trim();

    const auth = email ? { username: email, password: token } : undefined;
    const authHeader = !email ? `Bearer ${token}` : undefined;

    return async function jiraUpload(
        issueKey: string,
        filename: string,
        fileBuffer: Buffer,
        mimeType = "application/octet-stream"
    ): Promise<unknown[]> {
        const form = new FormData();
        form.append("file", fileBuffer, { filename, contentType: mimeType });

        const headers: Record<string, string> = {
            "X-Atlassian-Token": "no-check",
            ...form.getHeaders(),
        };
        if (authHeader) headers["Authorization"] = authHeader;

        const response = await axios.post<unknown[]>(
            `${baseURL}/rest/api/3/issue/${issueKey}/attachments`,
            form,
            { auth, headers }
        );

        return response.data;
    };
}

// ── Backward-compatible singleton (used by stdio mode with .env creds) ────────
import * as dotenv from "dotenv";
dotenv.config();

let _defaultRequest: JiraRequestFn | null = null;

/** @deprecated Use createJiraClient() directly. */
export function jiraRequest<T = unknown>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown
): Promise<T> {
    if (!_defaultRequest) {
        const creds = credsFromEnv();
        if (!creds) {
            throw new Error(
                "JIRA_BASE_URL and JIRA_API_TOKEN must be set in environment variables."
            );
        }
        _defaultRequest = createJiraClient(creds);
    }
    return _defaultRequest<T>(method, path, body);
}
