import crypto from "node:crypto";
import { env } from "../env";

export type Field = { key: string; label: string; secret?: boolean; placeholder?: string; optional?: boolean };
export type ConnectorConfig = Record<string, string>;
export type RemoteFile = { id: string; name: string; size?: number; download: () => Promise<Buffer> };
export type TestResult = { ok: true; account: string; scopes?: string[] } | { ok: false; error: string };

export type Connector = {
  id: string; name: string; category: "Storage" | "CRM" | "ERP / Accounting" | "Productivity" | "Email";
  auth: "oauth2" | "credentials" | "planned"; description: string; fields?: Field[]; capabilities: string[];
  oauth?: { authUrl: string; tokenUrl: string; scopes: string[]; clientIdEnv: string; clientSecretEnv: string; extraAuthParams?: Record<string, string>; userInfo: (token: string) => Promise<string> };
  test?: (cfg: ConnectorConfig) => Promise<TestResult>;
  listFiles?: (cfg: ConnectorConfig) => Promise<RemoteFile[]>;
  importContacts?: (cfg: ConnectorConfig) => Promise<{ name: string; email?: string; kind: string }[]>;
};

const ALLOWED = /\.(pdf|docx|xlsx|xls|csv|txt|png|jpe?g)$/i;
const j = async <T,>(r: Response): Promise<T> => { if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`); return r.json() as Promise<T>; };
const T = (ms = 15000) => AbortSignal.timeout(ms);

export const appUrl = () => (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
export const redirectUri = () => `${appUrl()}/api/integrations/oauth/callback`;

/* signed OAuth state (CSRF protection): provider|orgId|userId|ts.hmac */
export function signState(p: { provider: string; orgId: string; userId: string }) { const body = `${p.provider}|${p.orgId}|${p.userId}|${Date.now()}`; const mac = crypto.createHmac("sha256", env.secret).update(body).digest("base64url"); return `${Buffer.from(body).toString("base64url")}.${mac}`; }
export function verifyState(state: string): { provider: string; orgId: string; userId: string } | null {
  const [b, mac] = state.split("."); if (!b || !mac) return null; const body = Buffer.from(b, "base64url").toString();
  const exp = crypto.createHmac("sha256", env.secret).update(body).digest("base64url"); if (exp.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(mac))) return null;
  const [provider, orgId, userId, ts] = body.split("|"); if (Date.now() - Number(ts) > 15 * 60_000) return null; return { provider, orgId, userId };
}

export async function refreshIfNeeded(c: Connector, cfg: ConnectorConfig): Promise<ConnectorConfig> {
  if (!c.oauth || !cfg.refresh_token) return cfg;
  if (cfg.expires_at && Number(cfg.expires_at) > Date.now() + 60_000) return cfg;
  const id = process.env[c.oauth.clientIdEnv], secret = process.env[c.oauth.clientSecretEnv]; if (!id || !secret) return cfg;
  const r = await fetch(c.oauth.tokenUrl, { method: "POST", signal: T(), headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: cfg.refresh_token, client_id: id, client_secret: secret }) });
  const t = await j<{ access_token: string; expires_in?: number; refresh_token?: string }>(r);
  return { ...cfg, access_token: t.access_token, refresh_token: t.refresh_token ?? cfg.refresh_token, expires_at: String(Date.now() + (t.expires_in ?? 3600) * 1000) };
}

const bearer = (cfg: ConnectorConfig) => ({ authorization: `Bearer ${cfg.access_token}` });

export const CONNECTORS: Connector[] = [
  { id: "google_drive", name: "Google Drive", category: "Storage", auth: "oauth2", description: "Import contracts and statements from Drive folders.", capabilities: ["import_files"],
    oauth: { authUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", scopes: ["https://www.googleapis.com/auth/drive.readonly", "openid", "email"], clientIdEnv: "GOOGLE_CLIENT_ID", clientSecretEnv: "GOOGLE_CLIENT_SECRET", extraAuthParams: { access_type: "offline", prompt: "consent" }, userInfo: async (t) => (await j<{ email: string }>(await fetch("https://www.googleapis.com/oauth2/v2/userinfo", { headers: { authorization: `Bearer ${t}` }, signal: T() }))).email },
    test: async (c) => { try { const u = await j<{ user: { emailAddress: string } }>(await fetch("https://www.googleapis.com/drive/v3/about?fields=user", { headers: bearer(c), signal: T() })); return { ok: true, account: u.user.emailAddress, scopes: ["drive.readonly"] }; } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) }; } },
    listFiles: async (c) => { const q = encodeURIComponent("trashed = false and mimeType != 'application/vnd.google-apps.folder'"); const r = await j<{ files: { id: string; name: string; size?: string }[] }>(await fetch(`https://www.googleapis.com/drive/v3/files?pageSize=30&orderBy=modifiedTime desc&q=${q}&fields=files(id,name,size)`, { headers: bearer(c), signal: T() })); return r.files.filter((f) => ALLOWED.test(f.name)).map((f) => ({ id: f.id, name: f.name, size: Number(f.size ?? 0), download: async () => Buffer.from(await (await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`, { headers: bearer(c), signal: T(60000) })).arrayBuffer()) })); } },
  { id: "onedrive", name: "Microsoft OneDrive", category: "Storage", auth: "oauth2", description: "Import files from OneDrive via Microsoft Graph.", capabilities: ["import_files"],
    oauth: { authUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize", tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token", scopes: ["Files.Read", "User.Read", "offline_access"], clientIdEnv: "MICROSOFT_CLIENT_ID", clientSecretEnv: "MICROSOFT_CLIENT_SECRET", userInfo: async (t) => (await j<{ userPrincipalName: string }>(await fetch("https://graph.microsoft.com/v1.0/me", { headers: { authorization: `Bearer ${t}` }, signal: T() }))).userPrincipalName },
    test: async (c) => { try { const u = await j<{ userPrincipalName: string }>(await fetch("https://graph.microsoft.com/v1.0/me", { headers: bearer(c), signal: T() })); return { ok: true, account: u.userPrincipalName, scopes: ["Files.Read"] }; } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) }; } },
    listFiles: async (c) => { const r = await j<{ value: { id: string; name: string; size?: number; file?: object }[] }>(await fetch("https://graph.microsoft.com/v1.0/me/drive/root/children?$top=50", { headers: bearer(c), signal: T() })); return r.value.filter((f) => f.file && ALLOWED.test(f.name)).map((f) => ({ id: f.id, name: f.name, size: f.size, download: async () => Buffer.from(await (await fetch(`https://graph.microsoft.com/v1.0/me/drive/items/${f.id}/content`, { headers: bearer(c), signal: T(60000) })).arrayBuffer()) })); } },
  { id: "dropbox", name: "Dropbox", category: "Storage", auth: "oauth2", description: "Import files from Dropbox.", capabilities: ["import_files"],
    oauth: { authUrl: "https://www.dropbox.com/oauth2/authorize", tokenUrl: "https://api.dropboxapi.com/oauth2/token", scopes: ["files.metadata.read", "files.content.read", "account_info.read"], clientIdEnv: "DROPBOX_CLIENT_ID", clientSecretEnv: "DROPBOX_CLIENT_SECRET", extraAuthParams: { token_access_type: "offline" }, userInfo: async (t) => (await j<{ email: string }>(await fetch("https://api.dropboxapi.com/2/users/get_current_account", { method: "POST", headers: { authorization: `Bearer ${t}` }, signal: T() }))).email },
    test: async (c) => { try { const u = await j<{ email: string }>(await fetch("https://api.dropboxapi.com/2/users/get_current_account", { method: "POST", headers: bearer(c), signal: T() })); return { ok: true, account: u.email }; } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) }; } },
    listFiles: async (c) => { const r = await j<{ entries: { ".tag": string; id: string; name: string; path_lower: string; size?: number }[] }>(await fetch("https://api.dropboxapi.com/2/files/list_folder", { method: "POST", headers: { ...bearer(c), "content-type": "application/json" }, body: JSON.stringify({ path: "", limit: 50 }), signal: T() })); return r.entries.filter((e) => e[".tag"] === "file" && ALLOWED.test(e.name)).map((f) => ({ id: f.id, name: f.name, size: f.size, download: async () => Buffer.from(await (await fetch("https://content.dropboxapi.com/2/files/download", { method: "POST", headers: { ...bearer(c), "Dropbox-API-Arg": JSON.stringify({ path: f.path_lower }) }, signal: T(60000) })).arrayBuffer()) })); } },
  { id: "hubspot", name: "HubSpot", category: "CRM", auth: "credentials", description: "Import companies and contacts as clients (private app token).", capabilities: ["import_contacts"], fields: [{ key: "access_token", label: "Private app access token", secret: true, placeholder: "pat-..." }],
    test: async (c) => { try { await j(await fetch("https://api.hubapi.com/crm/v3/objects/contacts?limit=1", { headers: bearer(c), signal: T() })); return { ok: true, account: "HubSpot portal", scopes: ["crm.objects.contacts.read"] }; } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) }; } },
    importContacts: async (c) => { const r = await j<{ results: { properties: { firstname?: string; lastname?: string; email?: string; company?: string } }[] }>(await fetch("https://api.hubapi.com/crm/v3/objects/contacts?limit=50&properties=firstname,lastname,email,company", { headers: bearer(c), signal: T() })); return r.results.map((x) => ({ name: [x.properties.firstname, x.properties.lastname].filter(Boolean).join(" ") || x.properties.company || x.properties.email || "Contact", email: x.properties.email, kind: "client" })); } },
  { id: "salesforce", name: "Salesforce", category: "CRM", auth: "credentials", description: "Connection check and account import (instance URL + access token).", capabilities: ["test"], fields: [{ key: "instance_url", label: "Instance URL", placeholder: "https://acme.my.salesforce.com" }, { key: "access_token", label: "Access token", secret: true }],
    test: async (c) => { try { const base = new URL(c.instance_url).origin; await j(await fetch(`${base}/services/data/`, { headers: bearer(c), signal: T() })); return { ok: true, account: base }; } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) }; } } },
  { id: "sap", name: "SAP", category: "ERP / Accounting", auth: "credentials", description: "Connection check against an SAP OData service (basic auth).", capabilities: ["test"], fields: [{ key: "base_url", label: "OData service URL", placeholder: "https://host/sap/opu/odata/sap/API_..." }, { key: "username", label: "Username" }, { key: "password", label: "Password", secret: true }],
    test: async (c) => { try { await j(await fetch(c.base_url, { headers: { authorization: `Basic ${Buffer.from(`${c.username}:${c.password}`).toString("base64")}`, accept: "application/json" }, signal: T() })); return { ok: true, account: new URL(c.base_url).host }; } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) }; } } },
  { id: "tally", name: "Tally", category: "ERP / Accounting", auth: "credentials", description: "Connection check against Tally's XML HTTP server.", capabilities: ["test"], fields: [{ key: "host", label: "Tally host:port", placeholder: "192.168.1.10:9000" }],
    test: async (c) => { try { const r = await fetch(`http://${c.host}`, { method: "POST", headers: { "content-type": "text/xml" }, body: "<ENVELOPE><HEADER><TALLYREQUEST>Export Data</TALLYREQUEST></HEADER><BODY><EXPORTDATA><REQUESTDESC><REPORTNAME>List of Companies</REPORTNAME></REQUESTDESC></EXPORTDATA></BODY></ENVELOPE>", signal: T() }); if (!r.ok) throw new Error(`${r.status}`); return { ok: true, account: c.host }; } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) }; } } },
  { id: "sharepoint", name: "SharePoint", category: "Storage", auth: "planned", description: "SharePoint document libraries (connector not built yet).", capabilities: [] },
  { id: "google_workspace", name: "Google Workspace", category: "Productivity", auth: "planned", description: "Docs, Sheets and Gmail ingestion (connector not built yet).", capabilities: [] },
  { id: "microsoft_365", name: "Microsoft 365", category: "Productivity", auth: "planned", description: "Word, Excel and Outlook ingestion (connector not built yet).", capabilities: [] },
  { id: "email", name: "Email (IMAP / API)", category: "Email", auth: "planned", description: "Ingest attachments from a mailbox (connector not built yet).", capabilities: [] },
  { id: "accounting", name: "Other accounting systems", category: "ERP / Accounting", auth: "planned", description: "QuickBooks, Zoho Books and others (connectors not built yet).", capabilities: [] },
];
export const getConnector = (id: string) => CONNECTORS.find((c) => c.id === id);
export const oauthConfigured = (c: Connector) => !!(c.oauth && process.env[c.oauth.clientIdEnv] && process.env[c.oauth.clientSecretEnv]);
