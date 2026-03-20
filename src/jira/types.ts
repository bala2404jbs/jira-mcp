export interface JiraAttachment {
    id: string;
    filename: string;
    mimeType: string;
    /** File size in bytes */
    size: number;
    created: string;
    author: { displayName: string; emailAddress?: string };
    /** Authenticated download URL for the attachment content */
    content: string;
    /** Thumbnail URL (only for image attachments) */
    thumbnail?: string;
}

export interface JiraIssue {
    id: string;
    key: string;
    self: string;
    /** May be absent when /search/jql is called without a fields filter */
    fields?: {
        summary: string;
        description?: unknown;
        status?: { name: string };
        issuetype?: { name: string };
        priority?: { name: string };
        assignee?: { displayName: string; emailAddress: string } | null;
        reporter?: { displayName: string; emailAddress: string } | null;
        project?: { key: string; name: string };
        labels?: string[];
        created?: string;
        updated?: string;
        attachment?: JiraAttachment[];
        comment?: {
            comments: JiraComment[];
            total: number;
        };
        [key: string]: unknown;
    };
}

export interface JiraComment {
    id: string;
    author: { displayName: string; emailAddress?: string };
    body: unknown;
    created: string;
    updated: string;
}

export interface JiraTransition {
    id: string;
    name: string;
    to: { name: string; statusCategory: { name: string } };
}

export interface JiraProject {
    id: string;
    key: string;
    name: string;
    projectTypeKey: string;
    description?: string;
    lead?: { displayName: string };
    issueTypes?: Array<{ id: string; name: string; subtask: boolean }>;
}

export interface JiraSearchResult {
    issues: JiraIssue[];
    /** Present in legacy GET /search response */
    total?: number;
    maxResults?: number;
    startAt?: number;
    /** Present in new POST /search/jql response */
    nextPageToken?: string;
    isLast?: boolean;
}
