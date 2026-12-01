declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    APP_ADMIN_EMAIL?: string;
    INVOICE_MAILBOX_ADDRESS?: string;
    INVOICE_MAILBOX_START_DATE?: string;
    GRAPH_TENANT_ID?: string;
    GRAPH_CLIENT_ID?: string;
    GRAPH_CLIENT_SECRET?: string;
    SHAREPOINT_SITE_ID?: string;
    SHAREPOINT_DRIVE_ID?: string;
    SHAREPOINT_DOCUMENT_FOLDER?: string;
  }
}
