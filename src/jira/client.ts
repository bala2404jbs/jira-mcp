import axios, { AxiosInstance } from "axios";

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
